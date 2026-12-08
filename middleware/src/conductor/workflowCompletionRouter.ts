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

import { isChannelEvent } from './channelBotOwnership.js';
import { foreignAgentSteps } from './eventRouter.js';
import type { ConductorIncidentRecorder } from './incidentRecorder.js';
import { runError, runErrorCategory, runErrorSentence, type ConductorRunErrorCode } from './runError.js';
import { WorkflowDisabledError, WorkflowNotFoundError, WorkflowNotPublishedError } from './runExecutor.js';
import type { ConductorRunExecutor } from './runExecutor.js';
import { RunAdmissionRefusedError, type ConductorRun, type RunAdmission } from './runStore.js';
import type { WorkflowTriggerLedger } from './workflowTriggerLedger.js';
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
  workflowStore: Pick<ConductorWorkflowStore, 'list' | 'getVersion' | 'getById'>;
  executor: Pick<ConductorRunExecutor, 'startRun'>;
  ledger: WorkflowTriggerLedger;
  incidents: Pick<ConductorIncidentRecorder, 'onStartWithoutRun'>;
  /** The agent a channel event was addressed to (`addressedAgentForEvent`); undefined
   *  when it does not resolve. Absent: no channel origin can be established. */
  addressedAgent?: (eventId: string, payload: JsonObject) => string | undefined;
  limits?: { maxDepth?: number; maxStarts?: number; windowMs?: number };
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
 * Called once from the executor's `notifyRunEnded` hook, in the process that ended the
 * run, after its terminal row is committed. An internal source of the conductor, not an
 * event id on `ConductorEventRouter` (ADR 0042: an id there could be emitted by anyone).
 *
 * A run that `completed` or `failed` is matched against the active version of every
 * library workflow whose `workflow` trigger names its slug; `cancelled`, previews (never
 * stored, never notified) and ephemeral workflows start nothing. Per target: outcome and
 * filter, enabled, the cycle and depth bounds, the sticky channel origin, then the start —
 * whose INSERT transaction holds the advisory locks, looks for an existing follow-up of
 * this source run (at most once, version 1) and counts the pair's starts (rate bound).
 *
 * Version 1 is at most once: an evaluation lost to a process kill between the commit
 * and this hook starts nothing, and nothing records that it was missed.
 */
export class ConductorWorkflowCompletionRouter {
  private readonly maxDepth: number;
  private readonly maxStarts: number;
  private readonly windowMs: number;

  constructor(private readonly deps: WorkflowCompletionRouterDeps) {
    this.maxDepth = deps.limits?.maxDepth ?? WORKFLOW_TRIGGER_MAX_DEPTH;
    this.maxStarts = deps.limits?.maxStarts ?? WORKFLOW_TRIGGER_MAX_STARTS;
    this.windowMs = deps.limits?.windowMs ?? WORKFLOW_TRIGGER_RATE_WINDOW_MS;
  }

  async onRunEnded(run: ConductorRun): Promise<CompletionResult> {
    const result: CompletionResult = { started: [], refused: [], skipped: [] };
    if (run.status !== 'completed' && run.status !== 'failed') return result;
    const source = await this.sourceOf(run, run.status);
    if (!source) return result;
    for (const candidate of await this.targetsOf(source.workflow.slug)) {
      try {
        await this.evaluate(source, candidate, result);
      } catch (err) {
        this.log(`run ${run.id} → '${candidate.workflow.slug}' failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return result;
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
   *  (all of them: one may follow `completed`, another `failed`). */
  private async targetsOf(slug: string): Promise<Candidate[]> {
    const candidates: Candidate[] = [];
    for (const workflow of await this.deps.workflowStore.list()) {
      if (!workflow.activeVersionId) continue;
      const version = await this.deps.workflowStore.getVersion(workflow.activeVersionId);
      if (!version) continue;
      const triggers = (version.graph.triggers ?? []).filter(
        (tr) => tr.kind === 'workflow' && (tr.sourceWorkflows ?? []).includes(slug),
      );
      if (triggers.length > 0) candidates.push({ workflow, graph: version.graph, triggers });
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
    const triggerSource: WorkflowTriggerSource = {
      sourceRunId: source.run.id,
      sourceWorkflowId: source.workflow.id,
      sourceWorkflowSlug: source.workflow.slug,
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
    } else if (err instanceof RunAdmissionRefusedError && err.reason === ALREADY_STARTED) {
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
   * reported it. In the double `notifyRunEnded` race (expire vs. cancel) a cycle or depth
   * hit therefore counts twice on the incident (`last_run_id` is null). Accepted version-1
   * residual: ADR 0435 has no evaluation mark; the reconciliation follow-up adds one.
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
   * string of at most 1,000 characters, a finite number, a boolean or null crosses; a
   * path into an agent step of the version the source ran on, or into the transcript, is
   * refused. A value that does not cross leaves its key out — nothing is truncated.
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
      const refusal = passPathRefusal(path, source.graph);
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
