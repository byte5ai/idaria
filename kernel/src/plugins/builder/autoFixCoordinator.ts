/**
 * AutoFixCoordinator (Option-C, C-4) — closes the build/error → fix
 * loop without administrator intervention.
 *
 * Architecture: bus-subscriber. The agent runtime listens to the same
 * SpecEventBus that the frontend SSE forwarder uses, so build_status
 * and runtime_smoke_status events flow through one canonical surface.
 * On every `*_failed` event for a draft whose
 * `spec.builder_settings.auto_fix_enabled` is true, the agent runtime
 *
 *   1. computes a stable fingerprint of the failure shape,
 *   2. dedupes per-buildN (one trigger per build, even if SSE replay
 *      delivers the same event twice),
 *   3. compares the fingerprint to the previous auto-attempt of the same
 *      kind (build or smoke); if the same fingerprint has now persisted
 *      for `MAX_IDENTICAL_ATTEMPTS` consecutive auto-attempts, it surfaces `stopped_loop`, flips
 *      the spec flag back to `auto_fix_enabled: false`, and refuses
 *      to fire again,
 *   4. otherwise emits `auto_fix_status: triggered` and fires a
 *      synthetic Builder turn with `composeFixPrompt(...)` as the
 *      user message — fire-and-forget; the agent's own runTurn
 *      iteration drives the rest of the rebuild loop.
 *
 * Loop-state is per-draft and in-memory (Map). The agent runtime must
 * be `ensureSubscribed`d when an administrator opens the workspace; the
 * SSE route is the natural seam. Subscriptions are idempotent.
 *
 * Why the `userEmail` indirection: runTurn requires it to scope the
 * draft load. The first `ensureSubscribed` call captures the email +
 * model from the active session/draft so subsequent failure-events
 * have everything they need without re-fetching session state.
 */

import { isAdminRouteOk, isToolSmokePass, isUiRouteOk } from './runtimeSmoke.js';
import { createHash, randomUUID } from 'node:crypto';

import { composeFixPrompt } from './composeFixPrompt.js';
import type { BuilderAgent } from './builderAgent.js';
import type { DraftStore } from './draftStore.js';
import type { SpecEventBus, SpecBusEvent } from './specEventBus.js';
import type { BuilderTurnRingBuffer } from './turnRingBuffer.js';
import type { DraftTurnLease, DraftTurnLock } from './draftTurnLock.js';
import { applySpecPatches } from './specPatcher.js';
import { parseAgentSpec } from './agentSpec.js';

export const MAX_IDENTICAL_ATTEMPTS = 3;

/** #2214 — an auto turn holds the draft lock; same budget as a chat turn. */
const DEFAULT_AUTO_TURN_TIMEOUT_MS = 900_000;

type ModelRef = string;

export interface AutoFixCoordinatorDeps {
  bus: SpecEventBus;
  draftStore: DraftStore;
  builderAgent: BuilderAgent;
  /** Fallback model reference when a draft has none recorded. */
  defaultModel: ModelRef;
  /** Optional ring buffer so auto-turn frames are replayable across
   *  tabs the same way an HTTP-route turn is. */
  turnRingBuffer?: BuilderTurnRingBuffer;
  /** #2214 — the draft lock the chat route uses too. An auto turn never
   *  starts while another turn runs on the draft, and the stop endpoint can
   *  end it. Absent (tests): auto turns run unguarded. */
  turnLock?: DraftTurnLock;
  /** Budget of one auto turn under the lock (ms). Default 900s. */
  turnTimeoutMs?: number;
  logger?: (...args: unknown[]) => void;
  /** Spec 2042 §5.10 — runs `work` as one administrator job started by
   *  `startedBy` (the kernel's `modelWork.run`), so its model calls have a
   *  context, a budget and a deadline. Absent (tests): `work` runs as is. */
  runAsJob?: <T>(startedBy: string, work: () => Promise<T>) => Promise<T>;
}

type FailureKind = 'build_failed' | 'smoke_failed';

interface FailureStreak {
  /** Last fingerprint we triggered for. */
  lastFp: string | null;
  /** Number of consecutive auto-attempts with `lastFp`. */
  consecutiveCount: number;
}

const emptyStreak = (): FailureStreak => ({ lastFp: null, consecutiveCount: 0 });

const emptyStreaks = (): Record<FailureKind, FailureStreak> => ({
  build_failed: emptyStreak(),
  smoke_failed: emptyStreak(),
});

interface DraftAutoFixState {
  userEmail: string;
  /** One streak per kind: every smoke follows a green build, so a green
   *  build must not end a streak of failed smokes (#3460). */
  streaks: Record<FailureKind, FailureStreak>;
  /** buildN values for which we've already triggered (per kind) so SSE
   *  replay doesn't fire twice for the same build. */
  triggeredByKind: Map<FailureKind, Set<number>>;
  /** Newest build whose smoke started. Smokes run detached, so an older one
   *  can report last; its result says nothing about the current build. */
  latestSmokeN: number;
  /**
   * Pause-lock: serialises auto-turns per draft. Set to the active
   * `turnId` when an auto-turn fires; cleared in the turn's finally
   * block. While non-null, `tryTrigger` short-circuits — without this
   * the rebuild a turn just kicked off can fire `build_status:failed`
   * for the next buildN BEFORE the original turn finished, leading to
   * overlapping turns ("jittery"). With it, every auto-turn runs to
   * completion (success OR error) before the next can fire.
   */
  inFlightTurnId: string | null;
  unsubscribe: () => void;
}

/** #3355 — every failure of the smoke is a tool `upstream` failure. */
function failedOnlyUpstream(ev: Extract<SpecBusEvent, { type: 'runtime_smoke_status' }>): boolean {
  const failed = (ev.results ?? []).filter((r) => !isToolSmokePass(r.status));
  return (
    ev.reason === 'tool_failures' &&
    failed.length > 0 &&
    failed.every((r) => r.upstream === true) &&
    (ev.adminRouteResults ?? []).every(isAdminRouteOk) &&
    (ev.uiRouteResults ?? []).every(isUiRouteOk)
  );
}

/**
 * Stable fingerprint over the failure shape. SHA-256 over a sorted,
 * normalised projection so the agent's incidental output (line numbers
 * shifting after a partial fix, error order changing) doesn't perturb
 * loop-detection. Field-by-field rationale:
 *
 *   - build_status: code-only because the message often embeds line
 *     numbers / paths that shift when the agent edits a slot.
 *     Sorted so order-of-emission doesn't matter.
 *   - smoke: toolId + status, ignoring durationMs and message text
 *     (timing varies; messages embed runtime values).
 */
export function computeFingerprint(
  ev:
    | Extract<SpecBusEvent, { type: 'build_status' }>
    | Extract<SpecBusEvent, { type: 'runtime_smoke_status' }>,
): string {
  let projection: string;
  if (ev.type === 'build_status') {
    const codes = (ev.errors ?? [])
      .map((e) => e.code)
      .filter((c): c is string => typeof c === 'string' && c.length > 0)
      .sort();
    projection = `build:${codes.join(',') || ev.reason || 'unknown'}`;
  } else {
    const tools = (ev.results ?? [])
      .filter((r) => !isToolSmokePass(r.status))
      .map((r) => `${r.toolId}:${r.status}`)
      .sort();
    const adminRoutes = (ev.adminRouteResults ?? [])
      .filter(
        (r) =>
          r.status === 'schema_violation' ||
          r.status === 'http_error' ||
          r.status === 'timeout',
      )
      .map((r) => `${r.endpoint}:${r.status}`)
      .sort();
    const toolsPart = tools.join(',') || 'no-tools';
    const adminPart = adminRoutes.join(',') || 'no-admin';
    projection = `smoke:${ev.reason ?? 'unknown'}:${toolsPart}|${adminPart}`;
  }
  return createHash('sha256').update(projection).digest('hex').slice(0, 16);
}

export class AutoFixCoordinator {
  private readonly bus: SpecEventBus;
  private readonly draftStore: DraftStore;
  private readonly builderAgent: BuilderAgent;
  private readonly defaultModel: ModelRef;
  private readonly turnRingBuffer: BuilderTurnRingBuffer | undefined;
  private readonly turnLock: DraftTurnLock | undefined;
  private readonly turnTimeoutMs: number;
  private readonly log: (...args: unknown[]) => void;
  private readonly runAsJob: NonNullable<AutoFixCoordinatorDeps['runAsJob']>;

  private readonly perDraft = new Map<string, DraftAutoFixState>();

  constructor(deps: AutoFixCoordinatorDeps) {
    this.bus = deps.bus;
    this.draftStore = deps.draftStore;
    this.builderAgent = deps.builderAgent;
    this.defaultModel = deps.defaultModel;
    this.turnRingBuffer = deps.turnRingBuffer;
    this.turnLock = deps.turnLock;
    this.turnTimeoutMs = deps.turnTimeoutMs ?? DEFAULT_AUTO_TURN_TIMEOUT_MS;
    this.log = deps.logger ?? (() => {});
    this.runAsJob = deps.runAsJob ?? ((_by, work) => work());
  }

  /**
   * Idempotent: registers a bus listener for the draft if not already
   * present. Captures the active administrator's `userEmail` so failure
   * events know who to attribute the auto-fix-turn to. Re-calling with
   * a new email is a no-op (the agent runtime does not impersonate
   * across administrators within a single draft session).
   */
  ensureSubscribed(draftId: string, userEmail: string): void {
    if (this.perDraft.has(draftId)) return;

    const state: DraftAutoFixState = {
      userEmail,
      streaks: emptyStreaks(),
      triggeredByKind: new Map(),
      latestSmokeN: 0,
      inFlightTurnId: null,
      unsubscribe: () => {},
    };
    state.unsubscribe = this.bus.subscribe(draftId, (ev) => {
      this.handleEvent(draftId, ev).catch((err: unknown) => {
        this.log('autoFix: handleEvent failed', draftId, err);
      });
    });
    this.perDraft.set(draftId, state);
  }

  /** Test-only inspector — exposes the fingerprint streak of one kind +
   *  in-flight pause-lock so loop-detection and serialisation can be
   *  asserted without poking private state. */
  inspectStreak(
    draftId: string,
    kind: FailureKind = 'build_failed',
  ): (FailureStreak & { inFlightTurnId: string | null }) | null {
    const s = this.perDraft.get(draftId);
    if (!s) return null;
    return { ...s.streaks[kind], inFlightTurnId: s.inFlightTurnId };
  }

  /** Drop all per-draft state. Test-only convenience. */
  reset(): void {
    for (const s of this.perDraft.values()) s.unsubscribe();
    this.perDraft.clear();
  }

  private async handleEvent(draftId: string, ev: SpecBusEvent): Promise<void> {
    const state = this.perDraft.get(draftId);
    if (!state) return;

    // We care about exactly two failure surfaces. Everything else
    // (spec_patch, build_status:building, etc.) is irrelevant to the
    // AutoFix loop. A success clears the streak of its own kind —
    // whatever the agent did worked, even if it happened in a non-auto
    // turn. A green build says nothing about the smoke that follows it.
    if (ev.type === 'build_status' && ev.phase === 'ok') {
      state.streaks.build_failed = emptyStreak();
      return;
    }
    if (ev.type === 'runtime_smoke_status') {
      if (ev.buildN < state.latestSmokeN) return;
      state.latestSmokeN = ev.buildN;
    }
    if (ev.type === 'runtime_smoke_status' && ev.phase === 'ok') {
      state.streaks.smoke_failed = emptyStreak();
      return;
    }
    if (ev.type === 'build_status' && ev.phase === 'failed') {
      await this.tryTrigger(draftId, state, ev, 'build_failed');
      return;
    }
    if (ev.type === 'runtime_smoke_status' && ev.phase === 'failed') {
      if (failedOnlyUpstream(ev)) {
        // #3355 — the external service is down; a paid turn cannot fix
        // that and may change working code. The smoke stays failed.
        this.log('autoFix: skip trigger — only the external service failed', {
          draftId,
          buildN: ev.buildN,
        });
        return;
      }
      await this.tryTrigger(draftId, state, ev, 'smoke_failed');
      return;
    }
  }

  private async tryTrigger(
    draftId: string,
    state: DraftAutoFixState,
    ev:
      | Extract<SpecBusEvent, { type: 'build_status' }>
      | Extract<SpecBusEvent, { type: 'runtime_smoke_status' }>,
    kind: FailureKind,
  ): Promise<void> {
    const buildN = ev.buildN ?? 0;

    // Pause-lock: an auto-turn is already running. Drop the trigger
    // silently — the inflight turn will produce its own follow-up
    // build_status frames; if those still fail, the agent runtime will
    // re-arm AFTER the lock clears in fireTurn's finally. Without this
    // gate the rebuild a turn just kicked off can fire failures for
    // the next buildN before the original turn finished, causing
    // overlapping turns and the "jittery" loop.
    if (state.inFlightTurnId !== null) {
      this.log('autoFix: skip trigger — auto-turn inflight', {
        draftId,
        kind,
        buildN,
        inFlight: state.inFlightTurnId,
      });
      return;
    }

    // Per-(buildN,kind) dedup: a repeated event for the same build fires
    // once. #1731 — only a real build number dedups; a failure without one
    // (spec / codegen stage) must not collapse onto a shared key. The key
    // is released again on every early return below that did not fire, so
    // a failure while Auto-Fix is off does not block a later trigger.
    let kindSet = state.triggeredByKind.get(kind);
    if (!kindSet) {
      kindSet = new Set();
      state.triggeredByKind.set(kind, kindSet);
    }
    const dedupKey = ev.buildN;
    if (dedupKey !== undefined) {
      if (kindSet.has(dedupKey)) {
        this.log('autoFix: skip trigger — already handled', { draftId, kind, buildN });
        return;
      }
      kindSet.add(dedupKey);
    }
    const release = (): void => {
      if (dedupKey !== undefined) kindSet.delete(dedupKey);
    };

    // Need an up-to-date spec to read the toggle and guard against an
    // administrator flipping it off mid-build. parseAgentSpec applies the
    // schema default so legacy drafts without builder_settings parse
    // cleanly (auto_fix_enabled: false).
    const draft = await this.draftStore.load(state.userEmail, draftId);
    if (!draft) {
      release();
      return;
    }
    let parsedSpec: ReturnType<typeof parseAgentSpec>;
    try {
      parsedSpec = parseAgentSpec(draft.spec);
    } catch {
      // Spec is mid-construction and not yet Zod-valid. AutoFix only
      // makes sense for specs that compile, so we wait for the
      // administrator to clean up enough to pass parseAgentSpec.
      release();
      return;
    }
    if (!parsedSpec.builder_settings.auto_fix_enabled) {
      release();
      return;
    }

    // #2214 — a turn already runs on the draft (an administrator turn): skip
    // before counting the fingerprint, so a skipped trigger does not use up
    // one of the MAX_IDENTICAL_ATTEMPTS. The next build re-triggers.
    const running = this.turnLock?.running(draftId);
    if (running) {
      this.log('autoFix: skipped, turn already running on draft', draftId, running.turnId);
      release();
      return;
    }

    const fp = computeFingerprint(ev);
    const streak = state.streaks[kind];
    if (streak.lastFp === fp) {
      streak.consecutiveCount += 1;
    } else {
      streak.lastFp = fp;
      streak.consecutiveCount = 1;
    }

    if (streak.consecutiveCount > MAX_IDENTICAL_ATTEMPTS) {
      // Already MAX_IDENTICAL_ATTEMPTS triggers fired with this fp;
      // refuse to fire a (MAX+1)-th. Flip the toggle back so the next
      // failure doesn't silently re-arm, and surface the loop-stop
      // banner via the bus.
      this.log(
        'autoFix: stopped_loop after',
        MAX_IDENTICAL_ATTEMPTS,
        'identical attempts',
        { draftId, kind, buildN, fp },
      );
      await this.flipToggleOff(draftId, state, parsedSpec).catch((err: unknown) => {
        this.log('autoFix: flipToggleOff failed', draftId, err);
      });
      this.bus.emit(draftId, {
        type: 'auto_fix_status',
        phase: 'stopped_loop',
        kind,
        buildN,
        identicalCount: streak.consecutiveCount - 1,
      });
      // Also reset so a future re-enable starts fresh.
      state.streaks = emptyStreaks();
      return;
    }

    // Acquire the pause-lock SYNCHRONOUSLY before emitting `triggered`
    // and before the `void fireTurn(...)` returns control to the event
    // loop, so any further bus events that land in the same tick see
    // the lock as held. Cleared in fireTurn's finally — including on
    // error paths — so a crashing turn does not wedge the lock.
    const turnId = randomUUID();
    // #2214 — the draft lock, taken in the same tick as the pause-lock and
    // the `running()` check above, so this only fails if that invariant
    // breaks; skip rather than run a second turn on the draft.
    const acquired = this.turnLock?.tryAcquire({
      draftId,
      turnId,
      userEmail: state.userEmail,
      source: 'auto_fix',
    });
    if (acquired && !acquired.ok) {
      this.log(
        'autoFix: skipped, turn already running on draft',
        draftId,
        acquired.running.turnId,
      );
      release();
      return;
    }
    const lease = acquired?.lease;
    state.inFlightTurnId = turnId;

    this.bus.emit(draftId, {
      type: 'auto_fix_status',
      phase: 'triggered',
      kind,
      buildN,
    });

    let userMessage: string;
    if (kind === 'build_failed') {
      userMessage = composeFixPrompt({
        kind: 'build_failed',
        buildN,
        reason: ev.type === 'build_status' ? ev.reason : undefined,
        errors:
          ev.type === 'build_status'
            ? ev.errors?.map((e) => ({
                path: e.file,
                line: e.line,
                col: e.column,
                code: e.code,
                message: e.message,
              }))
            : undefined,
      });
    } else if (
      ev.type === 'runtime_smoke_status' &&
      ev.reason === 'admin_route_schema_violation'
    ) {
      // Theme D: admin-route smoke failure — point the agent at the
      // route-handler contract, not at tools.
      userMessage = composeFixPrompt({
        kind: 'admin_route_schema_violation',
        buildN,
        adminRouteResults: ev.adminRouteResults,
      });
    } else if (
      ev.type === 'runtime_smoke_status' &&
      ev.reason === 'ui_route_render_failed'
    ) {
      // B.12-6 followup: ui-route render failure — point the agent at the
      // Tab-render contract (HTML + CSP frame-ancestors + non-empty body).
      userMessage = composeFixPrompt({
        kind: 'ui_route_render_failed',
        buildN,
        uiRouteResults: ev.uiRouteResults,
      });
    } else {
      userMessage = composeFixPrompt({
        kind: 'smoke_failed',
        buildN,
        smokeResults:
          ev.type === 'runtime_smoke_status' ? ev.results : undefined,
      });
    }

    // One administrator job per synthetic turn, attributed to the administrator whose
    // draft session switched auto-fix on.
    void this.runAsJob(state.userEmail, () =>
      this.fireTurn({
        draftId,
        userEmail: state.userEmail,
        userMessage,
        modelChoice: this.resolveDraftModel(draft.codegenModel),
        turnId,
        ...(lease ? { lease } : {}),
      }),
    )
      .catch((err: unknown) => {
        this.log('autoFix: fireTurn failed', draftId, err);
      })
      .finally(() => {
        lease?.release();
        // Only clear if WE are still the owner — a `reset()` between
        // start and finish (test-only) may have already wiped state.
        if (state.inFlightTurnId === turnId) {
          state.inFlightTurnId = null;
        }
      });
  }

  private resolveDraftModel(draftModel: string): ModelRef {
    return draftModel.trim().length > 0 ? draftModel : this.defaultModel;
  }

  private async fireTurn(opts: {
    draftId: string;
    userEmail: string;
    userMessage: string;
    modelChoice: ModelRef;
    /** Provided by `tryTrigger` so the same id is also stored in the
     *  pause-lock — we do not generate it here to keep the lock <-> turn
     *  identity 1:1. */
    turnId: string;
    /** #2214 — the draft lock this turn holds; its signal stops the turn. */
    lease?: DraftTurnLease;
  }): Promise<void> {
    const { turnId, lease } = opts;
    // #2214 — the lock blocks administrator turns, so a hung auto turn must not
    // hold it forever: abort it after the turn budget, like a chat turn.
    const timeoutTimer = lease
      ? setTimeout(() => lease.abort('timeout'), this.turnTimeoutMs)
      : undefined;
    timeoutTimer?.unref();
    this.turnRingBuffer?.start(turnId);
    const stamp = (ev: { type: string } & Record<string, unknown>): void => {
      // No-op when there's no ring buffer — auto-turn frames are still
      // visible to other tabs via the SpecEventBus path (spec_patch /
      // slot_patch / build_status emitted by the tools themselves).
      this.turnRingBuffer?.record(
        turnId,
        ev as Parameters<BuilderTurnRingBuffer['record']>[1],
      );
    };
    try {
      const iter = this.builderAgent.runTurn({
        draftId: opts.draftId,
        userEmail: opts.userEmail,
        userMessage: opts.userMessage,
        modelChoice: opts.modelChoice,
        turnId,
        ...(lease ? { signal: lease.signal } : {}),
      });
      for await (const ev of iter) {
        stamp(ev);
      }
    } finally {
      clearTimeout(timeoutTimer);
      this.turnRingBuffer?.finalize(turnId);
    }
  }

  private async flipToggleOff(
    draftId: string,
    state: DraftAutoFixState,
    currentSpec: ReturnType<typeof parseAgentSpec>,
  ): Promise<void> {
    if (!currentSpec.builder_settings.auto_fix_enabled) return;
    const patch = [
      {
        op: 'replace' as const,
        path: '/builder_settings/auto_fix_enabled',
        value: false,
      },
    ];
    const { spec: nextSpec } = applySpecPatches(currentSpec, patch);
    const draft = await this.draftStore.load(state.userEmail, draftId);
    if (!draft) return;
    await this.draftStore.update(state.userEmail, draftId, {
      spec: nextSpec,
    });
    this.bus.emit(draftId, {
      type: 'spec_patch',
      patches: patch,
      cause: 'agent',
    });
  }
}

