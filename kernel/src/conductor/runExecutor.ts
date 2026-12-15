import { randomUUID } from 'node:crypto';

import { checkHumanResponse, nextStep, parseIsoDurationMs, personalDataRetentionDays } from '@idaria/conductor-core';
import type { JsonObject, JsonValue, Step, WorkflowGraph } from '@idaria/conductor-core';
import { EMPTY_LABEL_SET, outsideAgentTurn, readersOf, UNKNOWN_READERS, type LabelSet, type Readers } from '@idaria/orchestrator';

import type { ConductorWorkflowStore } from './workflowStore.js';
import type { ConductorRun, ConductorRunStore, RunAdmission, RunTriggerKind } from './runStore.js';
import { RunLeaseLostError } from './runStore.js';
import { isTimerAwait } from './awaitStore.js';
import type { ConductorAwaitStore } from './awaitStore.js';
import type { StepEffects } from './stepEffects.js';
import type { StoredActionResult } from './typedActionResult.js';
import { canonicalizePrincipalId } from './principalId.js';
import {
  actionRunError,
  runError,
  runErrorCategory,
  runErrorFromThrow,
  runErrorSentence,
  stepNotInGraphError,
  timerMisconfiguredError,
  type ActionKind,
  type ConductorRunError,
} from './runError.js';
import { MCP_ACTION_PREFIX } from './mcpActionId.js';
import { WEBHOOK_POST_ACTION_ID } from './webhookPostActionId.js';
import { appendTranscript } from './transcript.js';
import { sanitizeRunContext } from './runContext.js';
import { workflowRunOrigin, type WorkflowTriggerOrigin } from './workflowTriggerSource.js';
import { renderAwaitMessage } from './runInterpolation.js';
import type { GroupMemberResolver } from './groupMemberResolver.js';
import type { AggregateMemberLookup } from '@idaria/channel-sdk';
import { growRunLabels, type RunDiscretion } from './runDiscretion.js';
import type { RunInTransaction, Transaction } from '../platform/transaction.js';

/** ADR 0438 — what a human step shows when the run's labels may not reach its holders. */
export const WITHHELD_AWAIT_MESSAGE =
  'A workflow step is waiting for your response. Its details are withheld here; open the run to see them.';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * ADR 0438 — the holders of a human step as readers. Holder ids are free text
 * (an e-mail, a channel id, a user id); only a list of idaria user ids (uuids)
 * names readers. Anything else is not known: fails closed.
 */
export function holderReaders(holders: readonly string[]): Readers {
  if (holders.length === 0 || !holders.every((h) => UUID_RE.test(h))) return UNKNOWN_READERS;
  return readersOf(holders.map((h) => h.toLowerCase()));
}

export class WorkflowNotFoundError extends Error {}
export class WorkflowDisabledError extends Error {}
export class WorkflowNotPublishedError extends Error {}
export class AwaitNotPendingError extends Error {}
/**
 * The await is open but its run is not parked on the step yet: the driver opens the
 * await first and parks the run after it. Nothing is recorded; the same answer is
 * accepted once the run is parked.
 */
export class AwaitRunNotParkedError extends Error {
  constructor(awaitId: string) {
    super(`await '${awaitId}' is not ready for an answer yet: its run is still being parked; answer again`);
    this.name = 'AwaitRunNotParkedError';
  }
}
/** #1706 — no await row carries this id at all (a stale or made-up awaitId), as
 *  opposed to one that exists but has already been answered/expired/cancelled.
 *  Separate so the administrator route can answer 404 instead of the 409 that reads
 *  as "this await of yours is closed". */
export class AwaitNotFoundError extends Error {}
/** A responder who is not a current holder tried to resolve an await (authorization gate). */
export class AwaitResponderNotHolderError extends Error {}
/** #2639 — a response does not match the human step's `responseSchema`; nothing
 *  is recorded and the await stays open. `problems` name paths and rules only. */
export class AwaitResponseInvalidError extends Error {
  constructor(
    awaitId: string,
    readonly problems: readonly string[],
  ) {
    super(`response to await '${awaitId}' does not match the step's responseSchema: ${problems.join('; ')}`);
    this.name = 'AwaitResponseInvalidError';
  }
}
/** #759 — cancel asked for a run that is already terminal (surfaced as 409). */
export class RunAlreadyEndedError extends Error {}

export interface PreviewStep {
  stepId: string;
  kind: 'agent' | 'action' | 'human' | 'timer';
  actor: string;
  postcondition: string;
  transition: string | null;
  result: JsonValue;
}

/**
 * #1699 — `failed` and its cause are one fact, so they are one variant: a dry
 * run is not persisted, which makes this the administrator's whole surface, and a
 * `failed` preview with no reason is exactly what the live trace was blamed for.
 */
export type PreviewResult =
  | { status: 'completed'; steps: PreviewStep[]; context: JsonObject }
  | { status: 'failed'; steps: PreviewStep[]; context: JsonObject; error: ConductorRunError };

const MAX_STEPS = 1000;
/** ADR 0419 — the throw of an action step that ends the run even when the
 *  step has a fallback (the first ones take it). */
export const MAX_ACTION_FAILURES_PER_STEP = 3;
/**
 * #2217 — a preview runs agent steps as real (tool-less) model turns inside one
 * HTTP request. A loop guarded on agent output used to end instantly on
 * placeholders; now every lap is a billed turn. A rehearsal needs a handful of
 * laps to show its path, not the engine's whole step budget.
 */
export const MAX_PREVIEW_AGENT_STEPS = 25;

/** #2217 — how a preview names an agent step it ran without tools. */
function previewAgentActor(step: Step): string {
  return `agent (preview, no tools):${step.agentId ?? '?'}`;
}

function asObject(v: JsonValue | undefined): JsonObject {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? v : {};
}

/**
 * The step result a human response becomes before it reaches the engine. Under `strict` the
 * `approved` flag is forced to a literal boolean so the engine (and #1698's rejection rule)
 * sees the decision that was actually made; without it the raw response passes through
 * unchanged, which is the documented fail-open contract.
 *
 * An object response keeps its other keys; a non-object response (string/array/number — always
 * a rejection under strict) survives under `raw`, so the step record and the run context never
 * lose the payload the decision was made on.
 *
 * Shared with `previewRun` (#1698): a dry run that normalized differently from the real run
 * showed the administrator the approval path the real run refuses.
 */
function normalizeHumanResult(response: JsonValue, strict: boolean): JsonValue {
  if (!strict) return response;
  return {
    ...(typeof response === 'object' && response !== null && !Array.isArray(response)
      ? (response as JsonObject)
      : { raw: response }),
    approved: isApproved(response, true),
  };
}

/**
 * A human response counts as approval unless it is explicitly `{ approved: false }` (the reject
 * button's payload). Fail-open by default: an absent/garbage/missing flag counts as approval, and
 * only a strict boolean `false` is a reject (the inbox sends a typed boolean). A guard step's
 * postcondition can still inspect the raw `responses` map for finer policy.
 *
 * #759 — with `strict` (the step's `human.strictApproval` flag) the polarity inverts: only an
 * explicit `{ approved: true }` approves, everything else — absent field, null, garbage — is a
 * rejection. For steps that gate irreversible actions.
 */
function isApproved(response: JsonValue, strict = false): boolean {
  const obj =
    typeof response === 'object' && response !== null && !Array.isArray(response)
      ? (response as JsonObject)
      : undefined;
  if (strict) return obj?.approved === true;
  return obj?.approved !== false;
}

// #330 C3 (review L1) — ONE ISO-8601 duration parser for validate-time and
// runtime (lives in conductor-core); re-exported so existing imports keep working.
export { parseIsoDurationMs } from '@idaria/conductor-core';

/**
 * Owns run advancement: the engine (`@idaria/conductor-core`) decides the path; this executor
 * performs per-step I/O (via StepEffects) and persists each step + accumulated context before
 * advancing (FR-004). A human step opens a durable await and parks the run as `waiting`; when a
 * human responds (resolveAwait) or the deadline passes (expireAwait) the run resumes.
 */
export class ConductorRunExecutor {
  private readonly workflowStore: ConductorWorkflowStore;
  private readonly runStore: ConductorRunStore;
  private readonly awaitStore: ConductorAwaitStore;
  private readonly effects: StepEffects;
  /** Late-bound group→members resolver — the required responders for a quorum='all' group await.
   *  Required (not optional) so a group-based 'all' can never silently degrade to 'any' when unwired.
   *
   *  #333 phase 3 — returns an `AggregateMemberLookup`, not a bare list, because both decisions
   *  this executor makes from it fail OPEN on a shrunken list: a quorum='all' would complete with
   *  too few approvals, and `openHumanAwait` would mistake "we could not ask" for "nobody holds
   *  this group" and take the fallback, skipping the human step entirely. The type forces both
   *  sites to see `partial`. */
  private readonly resolveGroupMembers: GroupMemberResolver;
  /** Issue #437 — fired once a REAL (non-dry-run) run reaches a terminal status
   *  ('completed'/'failed', and since #759 'cancelled'). Feeds the outbound webhook
   *  dispatcher; best-effort and never awaited inline — a slow/broken subscriber must
   *  not stall run driving. In the narrow expire-vs-cancel race the notification can
   *  fire twice for one run; subscribers must treat run-ended as at-least-once. */
  private readonly notifyRunEnded?: (run: ConductorRun) => void;
  /** ADR 0438 — the flow rule at the run's egresses the executor owns (a human step). */
  private readonly discretion?: RunDiscretion;
  /** ADR 0482 — runs an administrator's cancel and a human's answer as one step.
   *  Absent (tests with in-memory stores): each write runs on its own, as before. */
  private readonly transaction?: RunInTransaction;
  private readonly log: (msg: string) => void;

  constructor(deps: {
    workflowStore: ConductorWorkflowStore;
    runStore: ConductorRunStore;
    awaitStore: ConductorAwaitStore;
    effects: StepEffects;
    resolveGroupMembers: GroupMemberResolver;
    notifyRunEnded?: (run: ConductorRun) => void;
    discretion?: RunDiscretion;
    transaction?: RunInTransaction;
    log?: (msg: string) => void;
  }) {
    this.workflowStore = deps.workflowStore;
    this.runStore = deps.runStore;
    this.awaitStore = deps.awaitStore;
    this.effects = deps.effects;
    this.resolveGroupMembers = deps.resolveGroupMembers;
    this.notifyRunEnded = deps.notifyRunEnded;
    if (deps.discretion) this.discretion = deps.discretion;
    if (deps.transaction) this.transaction = deps.transaction;
    this.log = deps.log ?? (() => undefined);
  }

  /** One business step (ADR 0482): in a transaction when one is wired, else write by write. */
  private inStep<T>(work: (tx: Transaction | undefined) => Promise<T>): Promise<T> {
    return this.transaction ? this.transaction((tx) => work(tx)) : work(undefined);
  }

  async startRun(input: {
    slug: string;
    payload: JsonObject;
    triggerKind?: RunTriggerKind;
    triggerSource?: JsonValue | null;
    awaitCompletion?: boolean;
    /** ADR 0435 — checked in the run INSERT's transaction (a follow-up's at-most-once and
     *  rate bound). A refusal throws `RunAdmissionRefusedError`; no run is written. */
    admit?: RunAdmission;
    /** ADR 0438 — the label set the run starts with (a channel message's chat,
     *  the starting agent turn's labels, an inherited set). Absent = empty. */
    discretionLabels?: LabelSet;
  }): Promise<ConductorRun> {
    // #1702 — the initial context is caller-supplied, but the executor-owned keys
    // inside it are not up for grabs: a trigger payload that seeded
    // `stepAttempts` steered the loop budget, and one that seeded `steps` faked
    // results for steps that never ran. Stripped HERE, the one gate every
    // trigger kind (event/webhook, manual, cron, agent) passes through.
    const payload = sanitizeRunContext(input.payload);
    const wf = await this.workflowStore.getBySlug(input.slug);
    if (!wf) throw new WorkflowNotFoundError(`workflow '${input.slug}' not found`);
    if (wf.status === 'disabled') {
      this.log(`[conductor] suppressed trigger for disabled workflow '${input.slug}'`);
      throw new WorkflowDisabledError(`workflow '${input.slug}' is disabled`);
    }
    if (!wf.activeVersionId) throw new WorkflowNotPublishedError(`workflow '${input.slug}' has no active version`);
    const version = await this.workflowStore.getVersion(wf.activeVersionId);
    if (!version) throw new WorkflowNotPublishedError(`active version of '${input.slug}' missing`);

    const lease = randomUUID();
    const run = await this.runStore.create({
      workflowVersionId: version.id,
      entryStepId: version.graph.entryStepId,
      context: payload,
      triggerKind: input.triggerKind ?? 'manual',
      triggerSource: input.triggerSource ?? null,
      claimedBy: lease,
      ...(input.admit ? { admit: input.admit } : {}),
      discretionLabels: input.discretionLabels ?? EMPTY_LABEL_SET,
    });

    if (input.awaitCompletion) {
      return this.driveFrom(run.id, version.graph, version.graph.entryStepId, payload, lease);
    }
    const graph = version.graph;
    void this.driveFrom(run.id, graph, graph.entryStepId, payload, lease).catch((err) => {
      this.log(`[conductor] run ${run.id} drive crashed: ${err instanceof Error ? err.message : String(err)}`);
    });
    return run;
  }

  /**
   * The run's trigger, in the shape effects consume.
   *
   * Tolerant on purpose: a run that cannot be read back yields an EMPTY meta,
   * which effects treat as "not channel-triggered" — the same answer a manual
   * run gives. That is the safe direction here because the origin rule refuses
   * on a channel trigger it cannot attribute; an unreadable run must not be
   * turned into a channel trigger by accident.
   */
  private async triggerMetaFor(
    runId: string,
  ): Promise<{
    triggerKind?: RunTriggerKind;
    triggerEventId?: string;
    triggerOrigin?: WorkflowTriggerOrigin | null;
    workflowId?: string | null;
    publishedBy?: string | null;
  }> {
    const run = await this.runStore.get(runId);
    if (!run) return {};
    const source = run.triggerSource;
    const eventId =
      typeof source === 'object' && source !== null && !Array.isArray(source)
        ? (source as Record<string, unknown>)['eventId']
        : undefined;
    // The workflow behind the run's version — a `say` step's floor is checked
    // against it. Same tolerance as above: an unreadable version yields null,
    // and the say service then finds no matching attachment and stays silent
    // rather than posting on an unproven authority. (A preview never reaches
    // here: it stores no run and runs agent steps as tool-less turns, ADR 0043.)
    // ADR 0424 §9 — the version also names who published it.
    const version = await this.workflowStore.getVersion(run.workflowVersionId).catch(() => null);
    const workflowId = version?.workflowId ?? null;
    return {
      ...(run.triggerKind ? { triggerKind: run.triggerKind } : {}),
      ...(typeof eventId === 'string' && eventId !== ''
        ? { triggerEventId: eventId }
        : {}),
      // ADR 0435 — a follow-up carries its chain's channel origin to the step rule.
      ...(run.triggerKind === 'workflow' ? { triggerOrigin: workflowRunOrigin(source) } : {}),
      workflowId,
      // ADR 0424 §9 — who answers for the run's scoped tools.
      ...(version?.publishedBy ? { publishedBy: version.publishedBy } : {}),
    };
  }

  /**
   * Drive a run forward from `startStepId`. Human steps open an await and park. Every step/park
   * write is fenced on `lease` (the driver's claimed_by token): if a resume worker has taken the
   * run over (because this drive stalled past staleMs), the next write throws RunLeaseLostError and
   * this superseded driver stops — the new owner is now driving, so the run is never double-driven.
   *
   * ADR 0424 §8 — a run is no part of the agent turn it may have been started or resumed from
   * (a tool, an answer to an await): it is driven outside every agent turn, so whom its steps
   * are for is what its effects state for the run, never the readers of that turn.
   */
  private driveFrom(
    runId: string,
    graph: WorkflowGraph,
    startStepId: string,
    startContext: JsonObject,
    lease: string,
  ): Promise<ConductorRun> {
    return outsideAgentTurn(() => this.driveRun(runId, graph, startStepId, startContext, lease));
  }

  private async driveRun(
    runId: string,
    graph: WorkflowGraph,
    startStepId: string,
    startContext: JsonObject,
    lease: string,
  ): Promise<ConductorRun> {
    let context: JsonObject = { ...startContext };
    let currentStepId: string | null = startStepId;
    let seq = (await this.runStore.stepsForRun(runId)).length;
    // How this run began, read ONCE here rather than threaded through the five
    // `driveFrom` callers — three of them are resume paths that already hold
    // the run, and a sixth parameter on a private method is a worse seam than
    // one read per drive (an agent step costs an LLM turn; this costs a row).
    //
    // Effects need it to tell a run started by a message to a bot from one a
    // human or a schedule started: only the first has an addressed identity
    // whose permissions the work must stay inside.
    const triggerMeta = await this.triggerMetaFor(runId);
    // ADR 0438 — the run's label set, read with the run and grown by each step;
    // null for a run without a label record (from before conductor migration 0021).
    let runLabels: LabelSet | null = await this.runLabelsOf(runId);

    try {
      while (currentStepId && seq < MAX_STEPS) {
        const stepId: string = currentStepId;
        // #1699 — when this step actually began. The step row's `started_at`
        // used to come from its DEFAULT now(), in the same transaction (and
        // therefore at the same instant) as its `ended_at`, so every step's
        // duration read as zero. Captured before the step does anything.
        const stepStartedAt = new Date();
        // #759 — honour a pending administrator cancel at the step boundary. A
        // mid-step kill is deliberately not attempted: the at-least-once
        // effect window stays bounded to one step, exactly like crash
        // recovery. The synthetic step row is fenced on the lease, so a
        // superseded driver cannot also record the cancellation.
        if (await this.runStore.isCancelRequested(runId)) {
          await this.runStore.recordStepAndAdvance({
            runId, seq, stepId, actor: { kind: 'admin_cancel' },
            postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null,
            context, status: 'cancelled', claimedBy: lease, startedAt: stepStartedAt,
          });
          this.log(`[conductor] run ${runId} cancelled at step boundary '${stepId}'`);
          break;
        }
        const step = graph.steps.find((s) => s.id === stepId);
        if (!step) {
          await this.runStore.recordStepAndAdvance({
            runId, seq, stepId, actor: null, postconditionOutcome: 'n/a', transitionTaken: null,
            nextStepId: null, context, status: 'failed', claimedBy: lease, startedAt: stepStartedAt,
            error: stepNotInGraphError(stepId),
          });
          break;
        }

        // #330 C3 — deterministic per-step attempt counter. Bumped BEFORE the
        // step runs so a transition guard like `lt ctx.stepAttempts.moderate 24`
        // bounds assess/nudge loops without trusting the model to count.
        context = this.bumpStepAttempt(context, stepId);

        // #330 C3 — timer step: deterministic park. The awaitWorker's deadline
        // poll fires expireAwait, which follows the step's fallback (the
        // on-expiry edge) — the same machinery human deadlines already use.
        if (step.kind === 'timer') {
          const durationMs = parseIsoDurationMs(step.timer?.duration ?? null);
          if (!durationMs || !step.fallbackTransitionId) {
            // validate() catches this at publish time; a runtime miss must
            // fail loudly rather than park a run nothing can ever wake.
            await this.runStore.recordStepAndAdvance({
              runId, seq, stepId, actor: { kind: 'timer', invalid: true },
              postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null,
              context, status: 'failed', claimedBy: lease, startedAt: stepStartedAt,
              error: timerMisconfiguredError(stepId, durationMs ? 'fallback' : 'duration', {
                duration: step.timer?.duration ?? null,
                fallbackTransitionId: step.fallbackTransitionId ?? null,
              }),
            });
            break;
          }
          await this.awaitStore.create({
            runId,
            stepId: step.id,
            principalKind: 'timer',
            principalRef: 'timer',
            channelType: 'timer',
            message: `timer ${step.timer?.duration ?? ''}`,
            quorum: 'any',
            reminderIntervalMs: null,
            deadlineAt: new Date(Date.now() + durationMs),
            fallbackTransitionId: step.fallbackTransitionId,
            notifyOnOpen: false, // a timer has nobody to tell (#2569)
          });
          await this.runStore.park(runId, step.id, context, lease);
          // Same cancel-vs-park race close as the human park (#759).
          if (await this.runStore.isCancelRequested(runId)) {
            return this.finalizeCancelledWaitingRun(runId, lease);
          }
          this.log(`[conductor] run ${runId} parked on timer '${step.id}' (${step.timer?.duration ?? '?'})`);
          return (await this.runStore.get(runId)) ?? (await this.requireRun(runId));
        }

        // Human step → durable await + park; resolveAwait/expireAwait resume the run.
        if (step.kind === 'human') {
          const parked = await this.openHumanAwait(runId, step, context, lease, runLabels);
          if (parked) {
            // #759 — close the cancel-vs-park race: a cancel landing between
            // the loop-head check and this park would otherwise strand a
            // 'waiting' run with the flag set — reminders keep pinging and
            // nothing sweeps it. Re-check after the park (we still own the
            // lease) and finalize exactly like the waiting-path cancel.
            if (await this.runStore.isCancelRequested(runId)) {
              return this.finalizeCancelledWaitingRun(runId, lease);
            }
            return (await this.runStore.get(runId)) ?? (await this.requireRun(runId));
          }
          // No reachable holder → don't hang. Take the step's in-graph fallback (FR-024), else fail.
          const fb = step.fallbackTransitionId ? graph.transitions.find((tr) => tr.id === step.fallbackTransitionId) : undefined;
          await this.runStore.recordStepAndAdvance({
            runId, seq, stepId, actor: { kind: 'human', noHolder: true },
            postconditionOutcome: 'unmet', transitionTaken: fb?.id ?? null, nextStepId: fb?.target ?? null,
            context, status: fb ? 'running' : 'failed', claimedBy: lease, startedAt: stepStartedAt,
            // Recorded even when the fallback saves the run: it ends `completed`
            // and the administrator still has to see that a human was skipped.
            error: runError(
              'no_group_member',
              `human step '${stepId}' has no reachable holder for ${step.human?.principal.kind ?? 'principal'} '${step.human?.principal.ref ?? '?'}'`,
              {
                ...(fb ? { fallbackTransitionId: fb.id } : {}),
                principal: step.human?.principal.ref ?? null,
              },
            ),
          });
          if (!fb) break;
          currentStepId = fb.target;
          seq += 1;
          continue;
        }

        let exec;
        const stepMeta = { runId, ...triggerMeta, ...(runLabels !== null ? { runLabels } : {}) };
        try {
          exec = step.kind === 'agent'
            ? await this.effects.runAgentStep(step, context, stepMeta)
            : await this.effects.runActionStep(step, context, stepMeta);
        } catch (err) {
          this.log(`[conductor] run ${runId} step '${stepId}' threw: ${thrownText(err)}`);
          const ref = step.agentId ?? step.actionId ?? null;
          // The message is redacted and truncated by `runError` — a provider
          // error (the reported 429) carries both credentials and correlation
          // handles, which is why it could not simply be stored verbatim.
          // ADR 0419 — an action's cause is typed (sign-in expired, service
          // unreachable, refused, service error, plugin error).
          const cause = step.kind === 'action'
            ? actionRunError(err, actionKindOf(step.actionId), { stepKind: step.kind, ref })
            : runErrorFromThrow(err, { stepKind: step.kind, ref });
          // ADR 0419 — a failed ACTION takes the step's fallback (the graph's
          // error path, ADR 0131), exactly like an unmet postcondition. The
          // step's result is the typed failure, so the error path can read
          // `steps.<id>.error.category`. The cause is recorded on the step even
          // though the run goes on (as for `no_group_member`). Agent steps keep
          // failing the run: their turn reports its own failure (ADR 0404).
          // A fallback that leads back to the same action is bounded: the
          // MAX_ACTION_FAILURES_PER_STEP-th throw of a step ends the run, so a
          // service failing on sign-in is not called up to MAX_STEPS times.
          // ADR 0438 — a refused flow of the run is a typed step error that takes
          // the step's fallback, for an agent step too (its agent did not run).
          const takesFallback = step.kind === 'action' || cause.code === 'discretion_refused';
          let failures = 0;
          if (takesFallback) {
            context = this.bumpStepFailure(context, stepId);
            failures = asObject(context.stepFailures)[stepId] as number;
          }
          const budgetLeft = failures < MAX_ACTION_FAILURES_PER_STEP;
          const fb = takesFallback && step.fallbackTransitionId && budgetLeft
            ? graph.transitions.find((tr) => tr.id === step.fallbackTransitionId)
            : undefined;
          if (fb) {
            const result = actionFailureResult(cause);
            context = this.accumulate(context, stepId, result);
            context = appendTranscript(context, step, result);
            await this.runStore.recordStepAndAdvance({
              runId, seq, stepId, actor: { kind: step.kind, ref, failed: true },
              postconditionOutcome: 'unmet', transitionTaken: fb.id, nextStepId: fb.target, context, status: 'running',
              claimedBy: lease, startedAt: stepStartedAt,
              error: { ...cause, detail: { ...(cause.detail ?? {}), fallbackTransitionId: fb.id, failures } },
            });
            this.log(`[conductor] run ${runId} action '${stepId}' failed (${cause.code}) → fallback '${fb.id}'`);
            currentStepId = fb.target;
            seq += 1;
            continue;
          }
          const exhausted = takesFallback && Boolean(step.fallbackTransitionId) && !budgetLeft;
          await this.runStore.recordStepAndAdvance({
            runId, seq, stepId, actor: { kind: step.kind, ref },
            postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null, context, status: 'failed', claimedBy: lease,
            startedAt: stepStartedAt,
            error: exhausted
              ? { ...cause, detail: { ...(cause.detail ?? {}), failures, maxFailures: MAX_ACTION_FAILURES_PER_STEP } }
              : cause,
          });
          if (exhausted) {
            this.log(`[conductor] run ${runId} action '${stepId}' failed ${String(failures)} times — run ends (${cause.code})`);
          }
          break;
        }

        // #1703 — an effect may supply the postcondition for a step that declared
        // none (a refused `webhook.post` delivery); `nextStep` treats it as a default.
        const decision = nextStep(graph, stepId, exec.result, context, {
          ...(exec.defaultPostcondition ? { defaultPostcondition: exec.defaultPostcondition } : {}),
        });
        context = this.accumulate(context, stepId, exec.result);
        context = appendTranscript(context, step, exec.result);
        // ADR 0417 — the typed result goes to the step row with the graph's
        // person-field retention; the context above holds only its counts.
        const typed: TypedStepRecord | undefined = exec.typedResult
          ? { result: exec.typedResult, personalDataDays: personalDataRetentionDays(graph) }
          : undefined;
        // ADR 0438 — what the step added joins the run's set, written with the step
        // row in one transaction (the checkpoint of ADR 0128). A run without a label
        // record gains none.
        const labelled: LabelledStepRecord | undefined =
          runLabels !== null
            ? { runLabels: growRunLabels(runLabels, exec.addedLabels), ...(exec.addedLabels ? { stepLabels: exec.addedLabels } : {}) }
            : undefined;
        currentStepId = await this.applyDecision(
          runId, seq, stepId, exec.actor, decision, context, lease, stepStartedAt, typed,
          labelled, exec.stepError,
        );
        if (labelled) runLabels = labelled.runLabels;
        if (currentStepId) seq += 1;
      }

      // #1699 / US2-AS4 — the loop has TWO exits, and only one of them was
      // recorded. Every `break` above persists its step first, so falling out
      // with a step still pending can only mean the MAX_STEPS budget ran out —
      // and that left the run 'running' for ever with no row and no cause: the
      // silent hang with no recorded state AS4 forbids. `seq` equals the number
      // of rows already written, so MAX_STEPS is the free slot for this one.
      if (currentStepId && seq >= MAX_STEPS) {
        const stuckAt: string = currentStepId;
        await this.runStore.recordStepAndAdvance({
          runId, seq, stepId: stuckAt, actor: { kind: 'engine', maxSteps: MAX_STEPS },
          postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null,
          context, status: 'failed', claimedBy: lease, startedAt: new Date(),
          error: runError(
            'max_steps_exceeded',
            `run exceeded the ${String(MAX_STEPS)}-step budget, still pending at '${stuckAt}'`,
            { maxSteps: MAX_STEPS, stepId: stuckAt },
          ),
        });
        this.log(`[conductor] run ${runId} exceeded the ${String(MAX_STEPS)}-step budget at '${stuckAt}'`);
      }
    } catch (err) {
      if (err instanceof RunLeaseLostError) {
        this.log(`[conductor] run ${runId} drive yielded: ${err.message}`);
        return (await this.runStore.get(runId)) ?? (await this.requireRun(runId));
      }
      throw err;
    }

    // The while loop's natural exit represents "this drive is genuinely done" — a parked
    // human await and RunLeaseLostError both return earlier, above.
    return this.finalizeIfEnded((await this.runStore.get(runId)) ?? (await this.requireRun(runId)));
  }

  /**
   * Fires `notifyRunEnded` exactly once a run is observed in a genuinely terminal,
   * non-dry-run status (issue #437 — feeds the outbound webhook dispatcher).
   * Best-effort and fire-and-forget: a broken/slow subscriber must never affect run
   * driving, and a dry-run has no external effects to report.
   *
   * Centralizes the check used at every place a drive can stop without recursing back
   * into `driveFrom` — `driveFrom`'s own loop-exit (above) covers everything that
   * happens INSIDE a drive (including a direct in-loop terminal record, which never
   * goes through `applyDecision`); `resolveAwait` (a 'complete'
   * or 'stuck' decision that does not resume driving) and `expireAwait`'s no-fallback
   * branch each call this directly for the same reason.
   */
  private finalizeIfEnded(run: ConductorRun): ConductorRun {
    // 'cancelled' (#759) is a terminal outcome subscribers care about — a
    // webhook consumer watching for run end must not wait forever on a run an
    // administrator killed.
    if (
      (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled')
    ) {
      try {
        this.notifyRunEnded?.(run);
      } catch (err) {
        this.log(`[conductor] run ${run.id} notifyRunEnded threw: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return run;
  }

  /**
   * Re-drive a run left 'running' by a process restart (US2 / SC-002). The run's
   * `current_step_id` points at the next not-yet-executed step — `recordStepAndAdvance`
   * persists the COMPLETED step and only then advances the pointer — so re-driving from
   * there never re-runs a step that was already recorded. The single residual gap is a
   * step whose effect ran but whose record never committed (a crash mid-effect): that one
   * step is re-executed, the inherent at-least-once limit of crash-resume without effect
   * idempotency keys. Called only by the resume worker, after it has claimed the run.
   */
  async resumeRun(runId: string, lease: string): Promise<ConductorRun> {
    // #1699 — when this resume attempt began; the synthetic '(resume)' row below
    // is a step record like any other and must not carry a zero duration.
    const startedAt = new Date();
    const run = await this.requireRun(runId);
    if (run.status !== 'running') return run; // completed/parked between claim and resume
    if (!run.currentStepId) {
      // 'running' with no next step is an inconsistent state — finalize rather than hang.
      const seq = (await this.runStore.stepsForRun(runId)).length;
      await this.runStore.recordStepAndAdvance({
        runId, seq, stepId: '(resume)', actor: { kind: 'resume', reason: 'no_current_step' },
        postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null, context: run.context, status: 'failed', claimedBy: lease,
        startedAt,
        error: runError('resume_no_current_step', `run '${runId}' is 'running' with no current step — cannot resume`),
      });
      return (await this.runStore.get(runId)) ?? run;
    }
    const { graph } = await this.loadRunGraph(runId);
    this.log(`[conductor] resuming run ${runId} at step '${run.currentStepId}'`);
    return this.driveFrom(runId, graph, run.currentStepId, run.context, lease);
  }

  /**
   * #759 — administrator cancel. A 'waiting' run is finalized immediately (its
   * open awaits close as 'cancelled', a synthetic step records the actor);
   * a 'running' run gets the cancel flag and its driver honours it at the
   * next step boundary (`driveFrom`); a terminal run throws
   * {@link RunAlreadyEndedError} (409 at the route).
   */
  async cancelRun(runId: string, requestedBy: string): Promise<ConductorRun> {
    // ADR 0482 — the flag, the closed awaits, the lease and the synthetic step commit
    // together; run-ended (the webhook fan-out) fires only after the commit.
    const outcome = await this.inStep(async (tx) => {
      const flagged = await this.runStore.requestCancel(runId, requestedBy, tx);
      if (!flagged) {
        // Either unknown or already terminal — distinguish for the caller.
        const existing = await this.runStore.get(runId, tx);
        if (!existing) throw new WorkflowNotFoundError(`run '${runId}' not found`);
        throw new RunAlreadyEndedError(`run '${runId}' is already ${existing.status}`);
      }
      if (flagged.status === 'waiting') {
        return { finalized: true, run: await this.recordCancelledWaitingRun(runId, undefined, tx) } as const;
      }
      return { finalized: false, run: flagged } as const;
    });
    if (outcome.finalized) return this.finalizeIfEnded(outcome.run);
    this.log(`[conductor] run ${runId} cancel requested by '${requestedBy}' — driver will honour at the next step boundary`);
    return outcome.run;
  }

  /**
   * #759 — finalize a 'waiting' (or just-parked) run whose cancel flag is set:
   * close its open awaits as 'cancelled', record the synthetic administrator step,
   * fire run-ended. `lease` is passed when the caller still owns the run (the
   * park-race path inside driveFrom); absent, a fresh lease is acquired (the
   * route path, where the run is parked with no live driver). `requestedBy`
   * comes from the persisted flag — the columns are deliberately never
   * cleared, they are the load-bearing backstop for every cancel race.
   */
  private async finalizeCancelledWaitingRun(runId: string, lease?: string): Promise<ConductorRun> {
    // ADR 0482 — the closed awaits and the synthetic step commit together, the run row
    // locked first as in every step on a run and its awaits. A step record that fails
    // (or a lost lease) rolls the closed awaits back; run-ended fires after the commit.
    const run = await this.inStep(async (tx) => {
      if (tx) await this.runStore.lockForStep(runId, tx);
      return this.recordCancelledWaitingRun(runId, lease, tx);
    });
    return this.finalizeIfEnded(run);
  }

  /**
   * Finalize every 'waiting' run that still carries a cancel flag. A cancel
   * finalizes a waiting run in its own step, so such a run exists only where the
   * flag was set on a running run and the driver's finalizer after the park did
   * not commit: the cancel was acknowledged and nothing else completes it. Called
   * on the await worker's tick.
   *
   * The same step as every other cancel: the run row locked first and its status
   * read under the lock, so a driver that finalizes at the same moment and this
   * recovery write one cancellation step between them (the driver's lease check
   * refuses a run that is no longer waiting).
   *
   * The lock is taken without waiting: the tick that calls this also sends the
   * notices and reminders of every other run, and a run whose row another step
   * holds stays flagged and `waiting`, so the next tick lists it again.
   */
  async recoverPendingCancels(): Promise<void> {
    for (const runId of await this.runStore.listWaitingWithCancelRequested()) {
      try {
        const run = await this.inStep(async (tx) => {
          if (tx && !(await this.runStore.tryLockForStep(runId, tx))) return null;
          const current = await this.runStore.get(runId, tx);
          if (!current || current.status !== 'waiting' || current.cancelRequestedAt == null) return null;
          return this.recordCancelledWaitingRun(runId, undefined, tx);
        });
        if (run) this.finalizeIfEnded(run);
      } catch (err) {
        this.log(`[conductor] run ${runId} pending cancel not finalized: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** The writes of a cancel of a 'waiting' run; `tx` joins them to the caller's step. */
  private async recordCancelledWaitingRun(runId: string, lease?: string, tx?: Transaction): Promise<ConductorRun> {
    const run = await this.runStore.get(runId, tx);
    if (!run) throw new WorkflowNotFoundError(`run '${runId}' not found`);
    // A driver that parked the run finalizes only while it is still parked: an answer,
    // an expiry or another cancel that got to the run first has taken it over.
    if (lease && run.status !== 'waiting') throw new RunLeaseLostError(runId);
    const closed = await this.awaitStore.cancelForRun(runId, tx);
    const l = lease ?? randomUUID();
    if (!lease) await this.runStore.acquireLease(runId, l, tx);
    const seq = (await this.runStore.stepsForRun(runId, {}, tx)).length;
    await this.runStore.recordStepAndAdvance({
      runId, seq, stepId: run.currentStepId ?? '(cancel)',
      actor: {
        kind: 'admin_cancel',
        ...(run.cancelRequestedBy ? { requestedBy: run.cancelRequestedBy } : {}),
      },
      postconditionOutcome: 'n/a', transitionTaken: null, nextStepId: null,
      context: run.context, status: 'cancelled', claimedBy: l,
    }, tx);
    this.log(
      `[conductor] run ${runId} cancelled by '${run.cancelRequestedBy ?? 'admin'}' (${closed} await(s) closed)`,
    );
    return (await this.runStore.get(runId, tx)) ?? run;
  }

  /**
   * A human responded — resolve the await and resume the run.
   *
   * ADR 0446 — `responderId` may list the addresses of one person (a directory
   * person's mail and UPN): the first that is a current holder answers, and
   * none is the same refusal as a single non-holder.
   */
  async resolveAwait(awaitId: string, responderId: string | readonly string[], response: JsonValue): Promise<ConductorRun> {
    const aw = await this.awaitStore.get(awaitId);
    if (!aw) throw new AwaitNotFoundError(`await '${awaitId}' not found`);
    if (aw.status !== 'waiting') throw new AwaitNotPendingError(`await '${awaitId}' is not pending`);

    // Holders resolved LIVE (baton moves re-target) and canonicalized so a lowercased-email responder
    // (the channel layer always lowercases) matches an administrator-typed holder. Used for BOTH the
    // authorization gate below and the quorum='all' completeness check.
    //
    // #333 phase 3 — `membersPartial` is true when a member source could not answer, which makes
    // `required` a LOWER BOUND rather than the truth. It is deliberately NOT applied to the
    // authorization gate: a shrunken list there merely rejects a real holder, which fails closed.
    // It IS applied to the quorum='all' completeness check below, which fails OPEN.
    const groupMembers: AggregateMemberLookup =
      aw.principalKind === 'group'
        ? await this.resolveGroupMembers(aw.principalRef)
        : { members: [aw.principalRef], partial: false, bySource: [] };
    const required = [...groupMembers.members].map(canonicalizePrincipalId);
    const membersPartial = groupMembers.partial;
    const requiredSet = new Set(required);
    const candidates = (typeof responderId === 'string' ? [responderId] : [...responderId]).map(canonicalizePrincipalId);
    // ADR 0446 — the candidates are the addresses of ONE person (mail, UPN). Every one a holder is
    // written with counts as answered, so a group that lists the person twice completes 'all'.
    const answering = [...new Set(candidates.filter((id) => requiredSet.has(id)))];
    const responder = answering[0];

    // Authorization gate: only a current holder may resolve an await. Without this, the Action.Submit
    // payload (client-controllable, carries only awaitId) let any recipient of the card resolve a step
    // they don't own — including non-holders in a shared chat (review: Forge HIGH-1 / Claude M1).
    if (responder === undefined) {
      throw new AwaitResponderNotHolderError(`responder '${candidates.join(', ')}' is not a holder of await '${awaitId}'`);
    }

    // Loaded before the response is recorded: the step's #2639 `responseSchema` decides
    // whether it may be, and its #759 `strictApproval` flag how responses are interpreted.
    const { graph, run } = await this.loadRunGraph(aw.runId);
    const human = graph.steps.find((s) => s.id === aw.stepId)?.human;
    const strict = human?.strictApproval === true;
    if (human?.responseSchema !== undefined) {
      const check = checkHumanResponse(human.responseSchema, response);
      if (!check.ok) throw new AwaitResponseInvalidError(awaitId, check.problems);
    }

    // ADR 0482 — the responses, the closed await, the lease and the step record commit
    // together; the run drives on (agent turns, actions) only after the commit.
    const outcome = await this.inStep(async (tx) => {
      // The run before the await, the order a cancel takes them in.
      if (tx) await this.runStore.lockForStep(aw.runId, tx);
      // Serialises two answers to one await (see `lockWaiting`); a closed await stops here.
      if (tx && !(await this.awaitStore.lockWaiting(awaitId, tx))) {
        throw new AwaitNotPendingError(`await '${awaitId}' is not pending`);
      }
      // Read under the lock. The driver opens the await before it parks the run, and
      // the park writes the context the step counts with: an answer that got in
      // between would take the lease the park is fenced on and checkpoint the context
      // from before it. The await stays open and the responder answers again.
      const parked = await this.runStore.get(aw.runId, tx);
      if (!parked || parked.status === 'completed' || parked.status === 'failed' || parked.status === 'cancelled') {
        throw new AwaitNotPendingError(`await '${awaitId}' is not pending`);
      }
      if (parked.status !== 'waiting' || parked.currentStepId !== aw.stepId) {
        throw new AwaitRunNotParkedError(awaitId);
      }
      // A cancel recorded while the driver was parking outranks the answer: the run
      // ends with the cancellation step, as the recovery on the await worker's tick
      // would end it.
      if (parked.cancelRequestedAt != null) {
        return { cancelled: await this.recordCancelledWaitingRun(aw.runId, undefined, tx) } as const;
      }
      for (const id of answering) await this.awaitStore.recordResponse(awaitId, id, response, tx);

      // Quorum: 'any' resumes on the first response (feeding that response on). 'all' records each
      // response and resumes only once EVERY current holder has answered — holders resolved live, so a
      // baton move correctly changes who is required. The aggregate is fed to the engine for 'all'.
      //
      // #759 strictApproval — the executor NORMALIZES the result it feeds the engine: `approved`
      // becomes true only for an explicit `{approved:true}`. Postconditions keep reading
      // `stepResult.approved` unchanged. An object response keeps its other keys; a non-object
      // response (string/array/number — always a rejection under strict) survives under `raw` so
      // the step record and run context never lose the payload the decision was made on.
      let stepResult: JsonValue = normalizeHumanResult(response, strict);
      if (aw.quorum === 'all') {
        const responses = await this.awaitStore.listResponses(awaitId, tx);
        const respondedRequired = new Set(
          responses.map((r) => canonicalizePrincipalId(r.responderId)).filter((id) => requiredSet.has(id)),
        );
        // Empty `required` (a group with no current members, e.g. all batons moved away) is NOT
        // vacuously complete — that would let one stray response resolve a no-holder await. Such a
        // run stays waiting until its deadline fires the fallback (FR-024).
        //
        // #333 phase 3 — nor is a PARTIAL member list ever complete. The pre-existing guard above
        // covers the empty case; the partial case could not arise while members came only from the
        // local table, and it is the more dangerous one: `required` looks plausible and non-empty
        // while silently omitting whoever the unreachable source knows about, so a four-eyes
        // approval would complete on two. Failing closed stalls the run until its deadline fires
        // the fallback — the same well-trodden path an unanswered await already takes.
        const complete =
          !membersPartial && required.length > 0 && required.every((h) => respondedRequired.has(h));
        if (!complete) {
          if (membersPartial) {
            this.log(
              `[conductor] await ${awaitId} quorum 'all': REFUSING to complete — member list is partial (${groupMembers.bySource
                .filter((s) => s.lookup.outcome === 'unavailable')
                .map((s) => s.sourceId)
                .join(', ')} unavailable)`,
            );
          }
          this.log(`[conductor] await ${awaitId} quorum 'all': ${respondedRequired.size}/${required.length} required responded`);
          return { pending: true } as const;
        }
        // Aggregate over CURRENT required holders only — a holder who lost the baton (or whose stale
        // answer predates a baton move) must not skew `approved` or appear in `responses` (review C#1).
        const counted = responses.filter((r) => requiredSet.has(canonicalizePrincipalId(r.responderId)));
        stepResult = {
          quorum: 'all',
          approved: counted.every((r) => isApproved(r.response, strict)),
          responses: Object.fromEntries(counted.map((r) => [canonicalizePrincipalId(r.responderId), r.response])),
        };
      }

      const won = await this.awaitStore.close(awaitId, 'resolved', tx);
      if (!won) throw new AwaitNotPendingError(`await '${awaitId}' was already resolved`);

      const lease = randomUUID();
      await this.runStore.acquireLease(aw.runId, lease, tx); // take over the parked run's lease
      const decision = nextStep(graph, aw.stepId, stepResult, parked.context);
      const context = this.accumulate(parked.context, aw.stepId, stepResult);
      const seq = (await this.runStore.stepsForRun(aw.runId, {}, tx)).length;
      const next = await this.applyDecision(
        aw.runId, seq, aw.stepId, { kind: 'human', quorum: aw.quorum, resolvedUserId: responder }, decision, context, lease, aw.createdAt,
        undefined, undefined, undefined, tx,
      );
      return { pending: false, next, context, lease } as const;
    });
    if (outcome.cancelled) {
      this.finalizeIfEnded(outcome.cancelled);
      throw new AwaitNotPendingError(`await '${awaitId}' is not pending: its run was cancelled`);
    }
    if (outcome.pending) return (await this.runStore.get(aw.runId)) ?? (await this.requireRun(aw.runId));
    if (outcome.next) return this.driveFrom(aw.runId, graph, outcome.next, outcome.context, outcome.lease);
    return this.finalizeIfEnded((await this.runStore.get(aw.runId)) ?? run);
  }

  /** A deadline passed with no response — close the await and fire the in-graph fallback (FR-017). */
  async expireAwait(awaitId: string): Promise<void> {
    const aw = await this.awaitStore.get(awaitId);
    if (!aw || aw.status !== 'waiting') return;

    const { graph } = await this.loadRunGraph(aw.runId);
    const fallback = aw.fallbackTransitionId ? graph.transitions.find((tr) => tr.id === aw.fallbackTransitionId) : undefined;
    // #330 C3 — a timer expiry is the step doing exactly its job, not a
    // missed deadline; the actor says so, and the trace stays honest.
    const actor: JsonValue = isTimerAwait(aw) ? { kind: 'timer', ticked: true } : { kind: 'human', timedOut: true };
    // A timer expiring is the step working as designed — 'unmet' would lie.
    const expiredOutcome = isTimerAwait(aw) ? 'n/a' : 'unmet';
    // #1699 — a human deadline passing unanswered is a cause worth recording, on
    // the fallback path too (the run can end `completed` and the administrator still
    // needs to know nobody answered). A TIMER expiring is the step doing exactly
    // its job — same reasoning as `expiredOutcome` above — so it records none.
    const expiryError: ConductorRunError | null =
      isTimerAwait(aw)
        ? null
        : runError(
            'await_timed_out',
            `human step '${aw.stepId}' passed its deadline with no response from ${aw.principalKind} '${aw.principalRef}'`,
            {
              principal: aw.principalRef,
              ...(aw.deadlineAt ? { deadlineAt: aw.deadlineAt.toISOString() } : {}),
              ...(fallback ? { fallbackTransitionId: fallback.id } : {}),
            },
          );

    // ADR 0482 — the closed await, the lease and the step record commit together; the
    // fallback is driven and run-ended fires only after the commit.
    const expired = await this.inStep(async (tx) => {
      // The run before the await and the step row, the order a cancel and an answer take
      // them in: whichever step gets the run first finishes, and the other one finds the
      // await closed or the run ended instead of waiting on a row the first one holds.
      if (tx) await this.runStore.lockForStep(aw.runId, tx);
      // Read under the lock. The driver opens the await before it parks the run, and
      // the park writes the context the step counts with: an expiry that got in
      // between leaves the await open for the next tick instead of checkpointing the
      // context from before the park.
      const run = await this.runStore.get(aw.runId, tx);
      if (!run || run.status !== 'waiting' || run.currentStepId !== aw.stepId) return null;
      // A cancel recorded while the driver was parking outranks the deadline: the
      // await closes as cancelled, not as timed out, and no fallback is driven.
      if (run.cancelRequestedAt != null) {
        return { cancelled: await this.recordCancelledWaitingRun(aw.runId, undefined, tx) } as const;
      }
      const won = await this.awaitStore.close(awaitId, 'timed_out', tx);
      if (!won) return null;
      const l = randomUUID();
      await this.runStore.acquireLease(aw.runId, l, tx); // take over the parked run's lease
      const seq = (await this.runStore.stepsForRun(aw.runId, {}, tx)).length;
      await this.runStore.recordStepAndAdvance({
        runId: aw.runId, seq, stepId: aw.stepId, actor,
        postconditionOutcome: expiredOutcome, transitionTaken: fallback?.id ?? null, nextStepId: fallback?.target ?? null,
        context: run.context, status: fallback ? 'running' : 'failed', claimedBy: l,
        startedAt: aw.createdAt, error: expiryError,
      }, tx);
      return { lease: l, context: run.context };
    });
    if (expired === null) return;
    if (expired.cancelled) {
      this.finalizeIfEnded(expired.cancelled);
      return;
    }
    if (!fallback) {
      const ended = await this.runStore.get(aw.runId);
      if (ended) this.finalizeIfEnded(ended);
      return;
    }
    this.log(`[conductor] await ${awaitId} timed out → fallback '${fallback.id}' (run ${aw.runId})`);
    await this.driveFrom(aw.runId, graph, fallback.target, expired.context, expired.lease);
  }

  /**
   * Dry-run / preview (US8 / FR-029): simulate the workflow path in memory with NO persistence
   * and NO side effects — no conductor_runs/awaits rows, no real notification, no durable await.
   * Human steps are answered inline (supplied `humanResponses[stepId]`, default `{approved:true}`);
   * agent steps run a real turn WITHOUT tools (#2217, ADR 0043) — the agent's own prompt, model and
   * fact check, so a guard on its answer routes as it would live, but no connector, memory write,
   * helper, chat message or typing indicator; action steps are stubbed (irreversible connector
   * actions are not executed). Returns the full simulated step path so the administrator gains confidence
   * before activating.
   */
  async previewRun(slug: string, payload: JsonObject, humanResponses: Record<string, JsonValue> = {}): Promise<PreviewResult> {
    const wf = await this.workflowStore.getBySlug(slug);
    if (!wf) throw new WorkflowNotFoundError(`workflow '${slug}' not found`);
    if (!wf.activeVersionId) throw new WorkflowNotPublishedError(`workflow '${slug}' has no active version`);
    const version = await this.workflowStore.getVersion(wf.activeVersionId);
    if (!version) throw new WorkflowNotPublishedError(`active version of '${slug}' missing`);
    const graph = version.graph;

    // #1702 — a preview whose payload seeded `steps`/`stepAttempts` would
    // rehearse a path the real run cannot take. Same gate as startRun.
    let context: JsonObject = sanitizeRunContext(payload);
    let currentStepId: string | null = graph.entryStepId;
    const steps: PreviewStep[] = [];
    // #1699 — the preview's reason, same vocabulary as a persisted run's. It is
    // also the outcome: a preview fails exactly when it has a cause, so there is
    // no separate status flag that could disagree with it.
    let error: ConductorRunError | undefined;
    let guard = MAX_STEPS;
    let agentStepsLeft = MAX_PREVIEW_AGENT_STEPS;
    // ADR 0438 — a preview keeps its label set in memory with the same rules; it
    // stores no run and performs no egress.
    let previewLabels: LabelSet = EMPTY_LABEL_SET;

    while (currentStepId && guard-- > 0) {
      const stepId: string = currentStepId;
      const step = graph.steps.find((s) => s.id === stepId);
      if (!step) {
        error = stepNotInGraphError(stepId);
        break;
      }

      context = this.bumpStepAttempt(context, stepId);

      // #330 C3 — preview simulates a timer instantly: record it and follow
      // the on-expiry fallback (no parking in a dry-run).
      if (step.kind === 'timer') {
        const fb = step.fallbackTransitionId ? graph.transitions.find((tr) => tr.id === step.fallbackTransitionId) : undefined;
        steps.push({
          stepId,
          kind: step.kind,
          actor: 'timer (simulated instant)',
          postcondition: 'n/a',
          transition: fb?.id ?? null,
          result: { simulated: true, duration: step.timer?.duration ?? null },
        });
        if (!fb) {
          error = timerMisconfiguredError(stepId, 'fallback', {
            duration: step.timer?.duration ?? null,
            fallbackTransitionId: step.fallbackTransitionId ?? null,
          });
          break;
        }
        currentStepId = fb.target;
        continue;
      }

      let result: JsonValue;
      let actor: string;
      if (step.kind === 'human') {
        // #1698 — normalize exactly as `resolveAwait` does, or the dry run shows a path the
        // real run refuses: under strictApproval a malformed answer is a rejection, and a
        // rejection may not take an unguarded transition.
        result = normalizeHumanResult(humanResponses[stepId] ?? { approved: true }, step.human?.strictApproval === true);
        actor = 'human (inline)';
      } else if (step.kind === 'agent') {
        if (agentStepsLeft-- <= 0) {
          error = runError(
            'max_steps_exceeded',
            `preview ran ${String(MAX_PREVIEW_AGENT_STEPS)} agent steps, the preview budget, still pending at '${stepId}'`,
            { maxSteps: MAX_PREVIEW_AGENT_STEPS, stepId },
          );
          break;
        }
        // #2217 — a real, tool-less turn (the effect honours `preview`). A
        // rehearsal must report a throwing agent step, not 500 the preview route.
        try {
          const exec = await this.effects.runAgentStep(step, context, {
            runId: `preview:${slug}`,
            preview: true,
            runLabels: previewLabels,
          });
          result = exec.result;
          previewLabels = growRunLabels(previewLabels, exec.addedLabels);
        } catch (err) {
          error = runErrorFromThrow(err, { stepKind: step.kind, ref: step.agentId ?? null });
          this.log(`[conductor] preview '${slug}' step '${stepId}' threw: ${error.message ?? '(no message)'}`);
          break;
        }
        actor = previewAgentActor(step);
      } else {
        result = { simulated: true, actionId: step.actionId ?? null };
        actor = `action (stubbed):${step.actionId ?? '?'}`;
      }

      const decision = nextStep(graph, stepId, result, context);
      context = this.accumulate(context, stepId, result);
      steps.push({
        stepId,
        kind: step.kind,
        actor,
        postcondition: decision.postcondition,
        transition: decision.kind === 'advance' ? decision.transitionId : null,
        result,
      });

      if (decision.kind === 'advance') {
        currentStepId = decision.targetStepId;
      } else {
        if (decision.kind === 'stuck') {
          error = runError(decision.code, decision.message, { nodeIds: decision.nodeIds });
        }
        currentStepId = null;
      }
    }

    // Same budget exit as a real drive (#1699): a rehearsal that ran out of
    // steps used to read as a clean pass, which is the worst possible answer
    // to "would this workflow work?".
    if (currentStepId && !error) {
      error = runError(
        'max_steps_exceeded',
        `preview exceeded the ${String(MAX_STEPS)}-step budget, still pending at '${currentStepId}'`,
        { maxSteps: MAX_STEPS, stepId: currentStepId },
      );
    }

    return error ? { status: 'failed', steps, context, error } : { status: 'completed', steps, context };
  }

  // ── helpers ────────────────────────────────────────────────────────────────

  /** Opens a durable await + parks the run. Returns false (without parking) when a group principal has
   *  NO current holder — nobody could answer, so the caller takes the step's fallback instead of
   *  hanging the run forever (FR-024). */
  private async openHumanAwait(
    runId: string,
    step: Step,
    context: JsonObject,
    lease: string,
    runLabels: LabelSet | null,
  ): Promise<boolean> {
    const h = step.human;
    let holders: readonly string[] = h?.principal.kind === 'user' ? [h.principal.ref] : [];
    if (h?.principal.kind === 'group') {
      const lookup = await this.resolveGroupMembers(h.principal.ref);
      holders = lookup.partial ? [] : lookup.members;
      // #333 phase 3 — "no members" may only trigger the fallback when we actually KNOW there are
      // none. On a partial lookup an empty list means "we could not ask", and taking the fallback
      // there would skip the human step altogether — an approval silently bypassed by a directory
      // outage. Park instead: the await's own deadline reaches the same fallback later, but only
      // after giving the real holders a chance to answer.
      if (lookup.members.length === 0 && lookup.partial) {
        this.log(
          `[conductor] run ${runId} human step '${step.id}' group '${h.principal.ref}': member lookup is PARTIAL and empty — parking rather than taking the fallback`,
        );
      } else if (lookup.members.length === 0) {
        this.log(`[conductor] run ${runId} human step '${step.id}' group '${h.principal.ref}' has no current member`);
        return false;
      }
    }
    const deadlineMs = parseIsoDurationMs(h?.deadline ?? null);
    const reminderMs = parseIsoDurationMs(h?.reminderInterval ?? null);
    // create() is idempotent (one open await per run+step), so a crash-and-resume between
    // create and park never doubles the await; park is fenced on the lease.
    await this.awaitStore.create({
      runId,
      stepId: step.id,
      principalKind: h?.principal.kind ?? 'group',
      principalRef: h?.principal.ref ?? '',
      channelType: h?.channel ?? 'teams',
      // #1709 — the approver reads THIS string. Rendered once, here, against the
      // context the run is parked with: the await row is what the inbox, the card
      // and the reminder worker all read, so an unrendered message would reach a
      // person through every one of them. (A row written BEFORE this fix still holds
      // raw template text; awaitStore renders those on read.)
      // ADR 0438 §5 — a people egress: the holders get the step without rendered run
      // content when the run's labels may not reach them. The step still opens.
      message: (await this.awaitMayRender(runId, step.id, runLabels, holders))
        ? renderAwaitMessage(h?.message ?? '', context)
        : WITHHELD_AWAIT_MESSAGE,
      quorum: h?.quorum ?? 'any',
      reminderIntervalMs: reminderMs,
      deadlineAt: deadlineMs ? new Date(Date.now() + deadlineMs) : null,
      fallbackTransitionId: step.fallbackTransitionId ?? null,
      // #2569 (ADR 0422) — the await worker tells the holders on its next tick; a step can opt out.
      notifyOnOpen: h?.notifyOnOpen !== false,
    });
    await this.runStore.park(runId, step.id, context, lease);
    this.log(`[conductor] run ${runId} awaiting human at step '${step.id}' (${h?.principal.kind}:${h?.principal.ref})`);
    return true;
  }

  /** ADR 0438 — the run's stored label set; null = no label record (or no run). */
  private async runLabelsOf(runId: string): Promise<LabelSet | null> {
    const run = await this.runStore.get(runId);
    return run?.discretionLabels ?? null;
  }

  /**
   * ADR 0438 §5 — may a human step's message render run content for its holders?
   * A run without a label record, or with an empty set, renders as before. Without
   * the flow rule wired a labelled run renders nothing (fail closed).
   */
  private async awaitMayRender(
    runId: string,
    stepId: string,
    runLabels: LabelSet | null,
    holders: readonly string[],
  ): Promise<boolean> {
    if (runLabels === null || runLabels.labels.length === 0) return true;
    if (!this.discretion) return false;
    try {
      const readers = holderReaders(holders);
      const target = await this.discretion.peopleTarget(readers);
      return this.discretion.checkPeople(runLabels, target, { runId, stepId }).allowed;
    } catch (err) {
      this.log(`[conductor] run ${runId} human step '${stepId}': discretion check failed, details withheld: ${thrownText(err)}`);
      return false;
    }
  }

  private accumulate(context: JsonObject, stepId: string, result: JsonValue): JsonObject {
    const prev = asObject(context.steps);
    return { ...context, steps: { ...prev, [stepId]: result } };
  }

  /** #330 C3 — `ctx.stepAttempts[stepId]`: how often a step has been ENTERED
   *  in this run. Deterministic loop budget for guarded cycles. */
  private bumpStepAttempt(context: JsonObject, stepId: string): JsonObject {
    const prev = asObject(context.stepAttempts);
    const raw = prev[stepId];
    // Only a non-negative integer is a count. Anything else — a negative or
    // fractional number, Infinity, a string — restarts at 0 rather than
    // offsetting the budget (#1702 belt-and-braces: payloads are stripped at
    // startRun, but a run row persisted before that fix still carries one).
    const before = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
    return { ...context, stepAttempts: { ...prev, [stepId]: before + 1 } };
  }

  /** ADR 0419 — `ctx.stepFailures[stepId]`: how often an action step threw in
   *  this run; bounds a fallback that loops back to the same action. */
  private bumpStepFailure(context: JsonObject, stepId: string): JsonObject {
    const prev = asObject(context.stepFailures);
    const raw = prev[stepId];
    const before = typeof raw === 'number' && Number.isInteger(raw) && raw >= 0 ? raw : 0;
    return { ...context, stepFailures: { ...prev, [stepId]: before + 1 } };
  }

  /** Persist a step's decision; returns the next step id to drive, or null if the run ended/parked. */
  private async applyDecision(
    runId: string,
    seq: number,
    stepId: string,
    actor: JsonValue,
    decision: ReturnType<typeof nextStep>,
    context: JsonObject,
    lease: string,
    /** #1699 — when the step this decision closes began (the drive loop's capture,
     *  or an await's `created_at` for a human step that was parked meanwhile). */
    startedAt?: Date,
    /** ADR 0417 — an action's typed result, stored with the step row. */
    typed?: TypedStepRecord,
    /** ADR 0438 — the run's grown label set and the step's addition. */
    labelled?: LabelledStepRecord,
    /** ADR 0438 — a cause recorded on a step that completed (a refused `say`). */
    stepError?: ConductorRunError,
    /** ADR 0482 — the step's transaction, when the decision is part of one (an answered await). */
    tx?: Transaction,
  ): Promise<string | null> {
    if (decision.kind === 'advance') {
      await this.runStore.recordStepAndAdvance({
        runId, seq, stepId, actor, postconditionOutcome: decision.postcondition, transitionTaken: decision.transitionId,
        nextStepId: decision.targetStepId, context, status: 'running', claimedBy: lease, startedAt, ...typed, ...labelled,
        ...(stepError ? { error: stepError } : {}),
      }, tx);
      return decision.targetStepId;
    }
    if (decision.kind === 'complete') {
      await this.runStore.recordStepAndAdvance({
        runId, seq, stepId, actor, postconditionOutcome: decision.postcondition, transitionTaken: null,
        nextStepId: null, context, status: 'completed', claimedBy: lease, startedAt, ...typed, ...labelled,
        ...(stepError ? { error: stepError } : {}),
      }, tx);
      return null;
    }
    this.log(`[conductor] run ${runId} stuck at '${stepId}': ${decision.message}`);
    await this.runStore.recordStepAndAdvance({
      runId, seq, stepId, actor, postconditionOutcome: decision.postcondition, transitionTaken: null,
      nextStepId: stepId, context, status: 'failed', claimedBy: lease, startedAt, ...typed, ...labelled,
      // #1699 — the engine already classifies WHY advancement failed (ambiguous
      // guards vs. no fallback vs. a dangling fallback id) and names the nodes;
      // that classification used to reach the log line above and nothing else.
      // Its `StuckCode` values are part of the stored vocabulary unchanged.
      error: runError(decision.code, decision.message, { nodeIds: decision.nodeIds }),
    }, tx);
    return null;
  }

  private async loadRunGraph(runId: string): Promise<{ graph: WorkflowGraph; run: ConductorRun }> {
    const run = await this.requireRun(runId);
    const version = await this.workflowStore.getVersion(run.workflowVersionId);
    if (!version) throw new WorkflowNotPublishedError(`version for run '${runId}' missing`);
    return { graph: version.graph, run };
  }

  private async requireRun(runId: string): Promise<ConductorRun> {
    const run = await this.runStore.get(runId);
    if (!run) throw new WorkflowNotFoundError(`run '${runId}' not found`);
    return run;
  }
}

/** ADR 0419 — where an action id points, for typing a throw that carries no status. */
function actionKindOf(actionId: string | undefined): ActionKind {
  if (actionId?.startsWith(MCP_ACTION_PREFIX)) return 'mcp';
  if (actionId === WEBHOOK_POST_ACTION_ID) return 'webhook';
  return 'plugin';
}

/**
 * ADR 0419 — the result a failed action leaves in `ctx.steps.<id>` when its
 * fallback runs: code, category and the KERNEL's fixed sentence for the code,
 * never the service's or the plugin's text (the context reaches later agent
 * steps). The step row keeps the redacted message for the administrator.
 */
function actionFailureResult(cause: ConductorRunError): JsonObject {
  return {
    ok: false,
    error: { code: cause.code, category: runErrorCategory(cause.code), message: runErrorSentence(cause.code) },
  };
}

/** A thrown value for the server log; reading it never throws (ADR 0419). */
function thrownText(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return '(unreadable thrown value)';
  }
}

/** ADR 0417 — the typed-result columns of a step row. */
interface TypedStepRecord {
  result: StoredActionResult;
  personalDataDays: number;
}

/** ADR 0438 — the label columns written with a step row. */
interface LabelledStepRecord {
  runLabels: LabelSet;
  stepLabels?: LabelSet;
}
