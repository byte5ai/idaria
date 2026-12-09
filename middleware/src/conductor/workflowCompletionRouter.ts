import {
  evaluatePredicate,
  isWorkflowTriggerPassKey,
  passPathRefusal,
  resolvePath,
  WORKFLOW_TRIGGER_MAX_DEPTH,
  WORKFLOW_TRIGGER_PASS_MAX_CHARS,
  workflowTriggerOutcomes,
} from '@idaria/conductor-core';
import type { EvalScope, JsonObject, JsonValue, Trigger, WorkflowGraph } from '@idaria/conductor-core';

import { EMPTY_LABEL_SET } from '@idaria/orchestrator';

import { isChannelEvent } from './channelBotOwnership.js';
import { foreignAgentSteps } from './eventRouter.js';
import type { ConductorIncidentRecorder } from './incidentRecorder.js';
import { runError, runErrorCategory, runErrorSentence, type ConductorRunErrorCode } from './runError.js';
import { WorkflowDisabledError, WorkflowNotFoundError, WorkflowNotPublishedError } from './runExecutor.js';
import type { ConductorRunExecutor } from './runExecutor.js';
import { RunAdmissionRefusedError, type ConductorRun, type RunAdmission } from './runStore.js';
import type { WorkflowTriggerLedger } from './workflowTriggerLedger.js';
import type { WorkflowTriggerEvaluationMarks } from './workflowTriggerMarks.js';
import {
  readWorkflowTriggerSource,
  type WorkflowTriggerOrigin,
  type WorkflowTriggerSource,
} from './workflowTriggerSource.js';
import type { ConductorWorkflow, ConductorWorkflowStore } from './workflowStore.js';

/** ADR 0435 — starts per (source workflow, target workflow) in the rolling window. */
export const WORKFLOW_TRIGGER_MAX_STARTS = 60;
/** ADR 0435 — the rolling window of the rate bound. */
export const WORKFLOW_TRIGGER_RATE_WINDOW_MS = 60 * 60 * 1000;
/** #2669 — how far back the reconciliation pass looks for owed evaluations (the
 *  outbound webhooks' window). */
export const WORKFLOW_TRIGGER_RECONCILE_WINDOW_MS = 24 * 60 * 60 * 1000;
/** #2669 — a claim older than this was lost (process kill, failed evaluation). */
export const WORKFLOW_TRIGGER_CLAIM_STALE_MS = 5 * 60 * 1000;
/** #2669 — a run that ended this recently still belongs to its inline hook. */
export const WORKFLOW_TRIGGER_RECONCILE_GRACE_MS = 30 * 1000;
/** #2669 — owed evaluations taken per pass. */
const RECONCILE_BATCH = 50;

/** The unique key of migration 0020: one follow-up per (source run, target workflow). */
const FOLLOW_UP_UNIQUE_INDEX = 'conductor_runs_workflow_follow_up_uniq';

/** The admission guard's refusal reasons (`RunAdmissionRefusedError.reason`). */
const ALREADY_STARTED = 'follow_up_exists';
const RATE_LIMITED = 'trigger_rate_limited';

type Outcome = 'completed' | 'failed';

/** What one evaluation did, per target workflow. Returned for tests and logs. */
export interface CompletionResult {
  started: Array<{ workflowSlug: string; runId: string }>;
  /** A bound held the start back; an incident was opened on the target. */
  refused: Array<{ workflowSlug: string; code: ConductorRunErrorCode }>;
  /** Not started, logged only (filter, outcome, disabled target, origin, duplicate, pass). */
  skipped: Array<{ workflowSlug: string; reason: string }>;
}

export interface WorkflowCompletionRouterDeps {
  workflowStore: Pick<ConductorWorkflowStore, 'listWorkflowTriggerTargets' | 'getVersion' | 'getById'>;
  executor: Pick<ConductorRunExecutor, 'startRun'>;
  ledger: WorkflowTriggerLedger;
  /** #2669 — claim and done marks on the source run. Absent: every call evaluates
   *  (no reconciliation; tests that look at one evaluation). */
  marks?: WorkflowTriggerEvaluationMarks;
  /** #2669 — loads an owed run for the reconciliation pass. */
  loadRun?: (runId: string) => Promise<ConductorRun | null>;
  incidents: Pick<ConductorIncidentRecorder, 'onStartWithoutRun'>;
  /** The agent a channel event was addressed to (`addressedAgentForEvent`); undefined
   *  when it does not resolve. Absent: no channel origin can be established. */
  addressedAgent?: (eventId: string, payload: JsonObject) => string | undefined;
  limits?: { maxDepth?: number; maxStarts?: number; windowMs?: number; claimStaleMs?: number; reconcileWindowMs?: number; reconcileGraceMs?: number };
  log?: (msg: string) => void;
}

/** The ending run as the chain sees it: where it sits and what binds it. */
interface ChainPosition {
  depth: number;
  chain: string[];
  origin: WorkflowTriggerOrigin | null;
}

interface SourceRun {
  run: ConductorRun;
  outcome: Outcome;
  workflow: ConductorWorkflow;
  graph: WorkflowGraph;
  position: ChainPosition;
  record: JsonObject;
}

/** A library workflow with every `workflow` trigger of its active version naming the source. */
interface Candidate {
  workflow: ConductorWorkflow;
  graph: WorkflowGraph;
  triggers: Trigger[];
}

/** A candidate with the trigger that fired: the first whose outcome and filter match. */
interface Target {
  workflow: ConductorWorkflow;
  graph: WorkflowGraph;
  trigger: Trigger;
}

/**
 * ADR 0435 — a workflow starts when a run of another workflow ends.
 *
 * Called from the executor's `notifyRunEnded` hook, in the process that ended the run,
 * after its terminal row is committed, and from the reconciliation pass (`reconcile`) for
 * a run whose evaluation that hook never finished. An internal source of the conductor,
 * not an event id on `ConductorEventRouter` (ADR 0042: an id there could be emitted by anyone).
 *
 * A run that `completed` or `failed` is matched against the active version of every
 * library workflow whose `workflow` trigger names its slug; `cancelled`, previews (never
 * stored, never notified) and ephemeral workflows start nothing. Per target: outcome and
 * filter, enabled, the cycle and depth bounds, the sticky channel origin, then the start —
 * whose INSERT transaction holds the advisory locks, looks for an existing follow-up of
 * this source run and counts the pair's starts (rate bound); the unique key of migration
 * 0020 is the second line behind that lookup.
 *
 * Exactly once (#2669): the evaluation claims the source run first and marks it done
 * after every target was evaluated. A claim that never gets its done mark (process kill,
 * a target that failed unexpectedly) goes stale and the reconciliation pass evaluates
 * the run again; targets already started are found by the lookup and not started twice.
 */
export class ConductorWorkflowCompletionRouter {
  private readonly maxDepth: number;
  private readonly maxStarts: number;
  private readonly windowMs: number;
  private readonly claimStaleMs: number;
  private readonly reconcileWindowMs: number;
  private readonly reconcileGraceMs: number;

  constructor(private readonly deps: WorkflowCompletionRouterDeps) {
    this.maxDepth = deps.limits?.maxDepth ?? WORKFLOW_TRIGGER_MAX_DEPTH;
    this.maxStarts = deps.limits?.maxStarts ?? WORKFLOW_TRIGGER_MAX_STARTS;
    this.windowMs = deps.limits?.windowMs ?? WORKFLOW_TRIGGER_RATE_WINDOW_MS;
    this.claimStaleMs = deps.limits?.claimStaleMs ?? WORKFLOW_TRIGGER_CLAIM_STALE_MS;
    this.reconcileWindowMs = deps.limits?.reconcileWindowMs ?? WORKFLOW_TRIGGER_RECONCILE_WINDOW_MS;
    this.reconcileGraceMs = deps.limits?.reconcileGraceMs ?? WORKFLOW_TRIGGER_RECONCILE_GRACE_MS;
  }

  async onRunEnded(run: ConductorRun): Promise<CompletionResult> {
    const result: CompletionResult = { started: [], refused: [], skipped: [] };
    if (run.status !== 'completed' && run.status !== 'failed') return result;
    const { marks } = this.deps;
    // Someone else evaluates (or did): the double hook call, or the pass and the hook.
    if (marks && !(await marks.claim(run.id, this.claimStaleMs))) return result;
    const source = await this.sourceOf(run, run.status);
    let complete = true;
    if (source) {
      for (const candidate of await this.targetsOf(source.workflow.slug)) {
        try {
          await this.evaluate(source, candidate, result);
        } catch (err) {
          complete = false;
          this.log(`run ${run.id} → '${candidate.workflow.slug}' failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    }
    // A target that failed unexpectedly leaves the claim to go stale: the pass retries
    // the run, and the targets started meanwhile are found by the follow-up lookup.
    if (marks && complete) await marks.markEvaluated(run.id);
    return result;
  }

  /**
   * #2669 — evaluate the runs whose evaluation was lost: ended `completed`/`failed` in
   * the last 24 hours, never marked done, claim missing or stale. Returns how many owed
   * runs it took up (one that another process claimed meanwhile counts too). A no-op
   * without marks.
   */
  async reconcile(): Promise<number> {
    const { marks, loadRun } = this.deps;
    if (!marks || !loadRun) return 0;
    const owed = await marks.listOwed({
      windowMs: this.reconcileWindowMs,
      graceMs: this.reconcileGraceMs,
      staleMs: this.claimStaleMs,
      limit: RECONCILE_BATCH,
    });
    let evaluated = 0;
    for (const runId of owed) {
      try {
        const run = await loadRun(runId);
        if (!run) continue;
        const result = await this.onRunEnded(run);
        evaluated += 1;
        if (result.started.length > 0 || result.refused.length > 0) {
          this.log(`reconciled run ${runId}: ${String(result.started.length)} started, ${String(result.refused.length)} refused`);
        }
      } catch (err) {
        this.log(`reconciling run ${runId} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return evaluated;
  }

  private async sourceOf(run: ConductorRun, outcome: Outcome): Promise<SourceRun | null> {
    const version = await this.deps.workflowStore.getVersion(run.workflowVersionId);
    const workflow = version ? await this.deps.workflowStore.getById(version.workflowId) : null;
    if (!version || !workflow) return null;
    // Ephemeral workflows belong to the conversation that started them: never a source.
    if (workflow.origin === 'ephemeral') return null;
    const position = this.positionOf(run);
    if (!position) {
      this.log(`run ${run.id} carries an unreadable workflow-trigger record; it starts no follow-up`);
      return null;
    }
    return { run, outcome, workflow, graph: version.graph, position, record: sourceRunRecord(run, workflow.slug, outcome) };
  }

  /** Depth, chain and origin of the ending run; null for an unreadable follow-up record. */
  private positionOf(run: ConductorRun): ChainPosition | null {
    if (run.triggerKind === 'workflow') {
      const source: WorkflowTriggerSource | null = readWorkflowTriggerSource(run.triggerSource);
      return source ? { depth: source.depth, chain: source.chain, origin: source.origin } : null;
    }
    return { depth: 0, chain: [], origin: this.channelOriginOf(run) };
  }

  /** The first hop of a chain that began with a message to a bot. */
  private channelOriginOf(run: ConductorRun): WorkflowTriggerOrigin | null {
    if (run.triggerKind !== 'event' && run.triggerKind !== 'webhook') return null;
    const source = run.triggerSource;
    const eventId =
      typeof source === 'object' && source !== null && !Array.isArray(source) ? source['eventId'] : undefined;
    if (typeof eventId !== 'string' || !isChannelEvent(eventId)) return null;
    let addressedAgent: string | undefined;
    try {
      addressedAgent = this.deps.addressedAgent?.(eventId, run.context);
    } catch (err) {
      this.log(`addressed-agent lookup for run ${run.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    return { eventId, addressedAgent: addressedAgent ?? null };
  }

  /** Library workflows whose active version declares `workflow` triggers naming `slug`
   *  (all of them: one may follow `completed`, another `failed`). One query (#2669); the
   *  triggers are matched again here, the query only narrows. */
  private async targetsOf(slug: string): Promise<Candidate[]> {
    const candidates: Candidate[] = [];
    for (const { workflow, graph } of await this.deps.workflowStore.listWorkflowTriggerTargets(slug)) {
      const triggers = (graph.triggers ?? []).filter(
        (tr) => tr.kind === 'workflow' && (tr.sourceWorkflows ?? []).includes(slug),
      );
      if (triggers.length > 0) candidates.push({ workflow, graph, triggers });
    }
    return candidates;
  }

  /** The first trigger whose outcome and filter match, or why none did. */
  private firingTrigger(source: SourceRun, candidate: Candidate): Trigger | 'outcome_not_listed' | 'filter_not_matched' {
    const byOutcome = candidate.triggers.filter((tr) => workflowTriggerOutcomes(tr).includes(source.outcome));
    if (byOutcome.length === 0) return 'outcome_not_listed';
    const scope = { ctx: source.run.context, stepResult: source.record };
    return byOutcome.find((tr) => !tr.filter || evaluatePredicate(tr.filter, scope)) ?? 'filter_not_matched';
  }

  private async evaluate(source: SourceRun, candidate: Candidate, result: CompletionResult): Promise<void> {
    const slug = candidate.workflow.slug;
    const skip = (reason: string, detail: string): void => {
      result.skipped.push({ workflowSlug: slug, reason });
      this.log(`run ${source.run.id} did not start '${slug}' (${reason}): ${detail}`);
    };
    const trigger = this.firingTrigger(source, candidate);
    if (trigger === 'outcome_not_listed') {
      skip(trigger, `no workflow trigger follows '${source.outcome}'`);
      return;
    }
    if (trigger === 'filter_not_matched') {
      skip(trigger, 'the filter of every trigger following this outcome is false');
      return;
    }
    const target: Target = { workflow: candidate.workflow, graph: candidate.graph, trigger };
    if (target.workflow.status !== 'enabled') {
      skip('workflow_disabled', 'suppressed: the workflow is disabled');
      return;
    }
    const bound = this.boundHit(source, target);
    if (bound) {
      await this.refuse(source, target, bound, result);
      return;
    }
    const originRefusal = this.originRefusal(source.position.origin, target.graph);
    if (originRefusal) {
      skip('channel_origin', originRefusal);
      return;
    }
    await this.start(source, target, result);
  }

  private boundHit(source: SourceRun, target: Target): ConductorRunErrorCode | null {
    const { chain } = source.position;
    if (target.workflow.id === source.workflow.id || chain.includes(target.workflow.id)) return 'trigger_cycle';
    if (source.position.depth >= this.maxDepth) return 'trigger_chain_too_deep';
    return null;
  }

  /** ADR 0028 at every hop: a chain from a message to agent A runs only A's agent steps. */
  private originRefusal(origin: WorkflowTriggerOrigin | null, graph: WorkflowGraph): string | null {
    if (origin === null) return null;
    if (origin.addressedAgent === null) {
      const hasAgentSteps = graph.steps.some((s) => s.kind === 'agent');
      return hasAgentSteps
        ? `the chain began with '${origin.eventId}', whose addressed Agent could not be established, and the workflow has agent steps`
        : null;
    }
    const foreign = foreignAgentSteps(graph, origin.addressedAgent);
    return foreign.length > 0
      ? `the chain began with a message to Agent '${origin.addressedAgent}', but the workflow's agent steps run as ${foreign.map((a) => `'${a}'`).join(', ')}`
      : null;
  }

  private async start(source: SourceRun, target: Target, result: CompletionResult): Promise<void> {
    const slug = target.workflow.slug;
    const input = this.passedInput(source, target.trigger, slug);
    const payload: JsonObject = { sourceRun: source.record, ...(input ? { input } : {}) };
    // ADR 0438 §4 (owner decision 7a) — the follow-up starts with the ending run's whole
    // label set when at least one `pass` value resolved; otherwise only system data
    // (`sourceRun`) crossed and it starts empty. Transitive: an inherited set is handed
    // on under the same rule. A source run without a label record hands on nothing.
    const inherits = input !== undefined && Object.keys(input).length > 0 && source.run.discretionLabels !== null;
    const discretionLabels = inherits && source.run.discretionLabels !== null ? source.run.discretionLabels : EMPTY_LABEL_SET;
    const triggerSource: WorkflowTriggerSource = {
      sourceRunId: source.run.id,
      sourceWorkflowId: source.workflow.id,
      sourceWorkflowSlug: source.workflow.slug,
      targetWorkflowId: target.workflow.id,
      outcome: source.outcome,
      triggerId: target.trigger.id,
      depth: source.position.depth + 1,
      chain: [...source.position.chain, source.workflow.id],
      origin: source.position.origin,
    };
    try {
      const run = await this.deps.executor.startRun({
        slug,
        payload,
        triggerKind: 'workflow',
        triggerSource: triggerSource as unknown as JsonObject,
        admit: this.admission(source, target),
        discretionLabels,
      });
      result.started.push({ workflowSlug: slug, runId: run.id });
      this.log(`run ${source.run.id} (${source.outcome}) started run ${run.id} on '${slug}' (depth ${triggerSource.depth})`);
    } catch (err) {
      await this.onStartError(err, source, target, result);
    }
  }

  private async onStartError(err: unknown, source: SourceRun, target: Target, result: CompletionResult): Promise<void> {
    const slug = target.workflow.slug;
    const skip = (reason: string, detail: string): void => {
      result.skipped.push({ workflowSlug: slug, reason });
      this.log(`run ${source.run.id} did not start '${slug}' (${reason}): ${detail}`);
    };
    if (err instanceof RunAdmissionRefusedError && err.reason === RATE_LIMITED) {
      await this.refuse(source, target, 'trigger_rate_limited', result);
    } else if ((err instanceof RunAdmissionRefusedError && err.reason === ALREADY_STARTED) || isFollowUpUniqueViolation(err)) {
      skip('already_started', 'this run already started a follow-up of the workflow');
    } else if (err instanceof WorkflowDisabledError || err instanceof WorkflowNotFoundError || err instanceof WorkflowNotPublishedError) {
      // Disabled, removed or unpublished between the match and the start (FR-009).
      skip('workflow_disabled', `suppressed: ${err.message}`);
    } else {
      throw err;
    }
  }

  /** The guard the start's INSERT transaction runs: at most once, then the rate. */
  private admission(source: SourceRun, target: Target): RunAdmission {
    const { ledger } = this.deps;
    const key = { sourceRunId: source.run.id, sourceWorkflowId: source.workflow.id, targetWorkflowId: target.workflow.id };
    return async (client) => {
      await ledger.lock(client, key);
      if (await ledger.hasFollowUp(client, key.sourceRunId, key.targetWorkflowId)) return ALREADY_STARTED;
      const recent = await ledger.countRecentStarts(client, key.sourceWorkflowId, key.targetWorkflowId, this.windowMs);
      return recent >= this.maxStarts ? RATE_LIMITED : null;
    };
  }

  /**
   * A bound held the follow-up back: logged, and an incident on the target (ADR 0419).
   *
   * Recorded outside `admit` on purpose: no run row is written, so nothing under the
   * advisory lock could show that an earlier evaluation of the same ending already
   * reported it. The double `notifyRunEnded` call (expire vs. cancel) is held off by the
   * evaluation claim (#2669); only a run evaluated again after a lost claim can count a
   * cycle or depth hit twice on the incident (`last_run_id` is null).
   */
  private async refuse(source: SourceRun, target: Target, code: ConductorRunErrorCode, result: CompletionResult): Promise<void> {
    result.refused.push({ workflowSlug: target.workflow.slug, code });
    this.log(
      `run ${source.run.id} of '${source.workflow.slug}' did not start '${target.workflow.slug}': ${code} ` +
        `(depth ${source.position.depth}, chain ${source.position.chain.length}, trigger '${target.trigger.id}')`,
    );
    const error = runError(code, runErrorSentence(code), {
      sourceRunId: source.run.id,
      sourceWorkflowSlug: source.workflow.slug,
      triggerId: target.trigger.id,
      depth: source.position.depth,
    });
    await this.deps.incidents.onStartWithoutRun({ id: target.workflow.id, slug: target.workflow.slug }, 'workflow', error);
  }

  /**
   * The `pass` fields, as `input` of the follow-up, or undefined without `pass`. Only a
   * string of at most 1,000 characters, a finite number, a boolean or null crosses (the
   * retention bound of ADR 0417, kept by ADR 0438). A path into the transcript is
   * refused. A path into an agent step is refused only for a source run without a label
   * record (ADR 0435 as written); a labelled source run hands its set on with the value
   * (ADR 0438 §4). A value that does not cross leaves its key out — nothing is truncated.
   */
  private passedInput(source: SourceRun, trigger: Trigger, targetSlug: string): JsonObject | undefined {
    if (!trigger.pass) return undefined;
    const input: JsonObject = {};
    const scope: EvalScope = { ctx: source.run.context, stepResult: null };
    for (const [key, path] of Object.entries(trigger.pass)) {
      // Defensive: publish refuses such keys; a stored graph from before must not
      // write `__proto__` or a dotted key into the follow-up's context.
      if (!isWorkflowTriggerPassKey(key)) {
        this.log(`run ${source.run.id} → '${targetSlug}': pass key '${key}' left out (invalid_key)`);
        continue;
      }
      // Without the graph only the transcript rule applies (`passPathRefusal`).
      const refusal = passPathRefusal(path, source.run.discretionLabels === null ? source.graph : undefined);
      const value = refusal ? undefined : resolvePath(scope, `ctx.${path}`);
      const why = refusal ?? (value === undefined ? 'unresolved' : isPassableScalar(value) ? null : 'not_a_short_scalar');
      if (why) {
        this.log(`run ${source.run.id} → '${targetSlug}': pass '${key}' ('${path}') left out (${why})`);
        continue;
      }
      input[key] = value as JsonValue;
    }
    return input;
  }

  private log(msg: string): void {
    this.deps.log?.(`[conductor] workflow trigger: ${msg}`);
  }
}

/** #2669 — how often the reconciliation pass looks for owed evaluations. */
const RECONCILE_INTERVAL_MS = 60 * 1000;

/**
 * #2669 — the periodic reconciliation pass of the `workflow` trigger, like the outbound
 * webhooks' pass: a run whose follow-ups a process kill left unevaluated is evaluated
 * on the next tick of any process, within 24 hours of its end.
 */
export function startWorkflowTriggerReconcile(opts: {
  router: Pick<ConductorWorkflowCompletionRouter, 'reconcile'>;
  intervalMs?: number;
  log?: (msg: string) => void;
}): { stop: () => void } {
  const log = opts.log ?? ((): void => undefined);
  let running = false;
  const tick = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await opts.router.reconcile();
    } catch (err) {
      log(`[conductor] workflow trigger reconciliation failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      running = false;
    }
  };
  // No tick at boot: the first one waits an interval, so the channel identities a
  // chain's origin is resolved against are registered before owed runs are evaluated.
  const timer = setInterval(() => void tick(), opts.intervalMs ?? RECONCILE_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return { stop: () => clearInterval(timer) };
}

/** The INSERT of a follow-up hit migration 0020's unique key: another evaluation started it. */
function isFollowUpUniqueViolation(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const { code, constraint } = err as { code?: unknown; constraint?: unknown };
  return code === '23505' && constraint === FOLLOW_UP_UNIQUE_INDEX;
}

function isPassableScalar(value: JsonValue): boolean {
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  return typeof value === 'string' && value.length <= WORKFLOW_TRIGGER_PASS_MAX_CHARS;
}

/**
 * `sourceRun` of the follow-up's context: ids, status, code, time. The ending run's
 * context and its error MESSAGE never cross (ADR 0435 §1, ADR 0419: no foreign text in
 * a run context). Names no person.
 */
function sourceRunRecord(run: ConductorRun, workflowSlug: string, outcome: Outcome): JsonObject {
  const errorCode = outcome === 'failed' ? run.errorCode : null;
  return {
    runId: run.id,
    workflowSlug,
    outcome,
    errorCode,
    errorCategory: errorCode ? runErrorCategory(errorCode) : null,
    endedAt: (run.endedAt ?? new Date()).toISOString(),
  };
}
