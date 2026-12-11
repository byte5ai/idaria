import type {
  JsonObject,
  JsonValue,
  Predicate,
  Step,
} from '@idaria/conductor-core';

import type { RunTriggerKind } from './runStore.js';
import type { WorkflowTriggerOrigin } from './workflowTriggerSource.js';

import type { LabelSet } from '@idaria/orchestrator';

import type { ConductorRunError } from './runError.js';
import type { StoredActionResult } from './typedActionResult.js';

/** ADR 0417 — an action invoker's answer: the result text, plus a plugin
 *  handler's `structured` value when it returned one. */
export interface ActionInvocationResult {
  text: string;
  structured?: { kind: string; data: unknown };
}

/** What an action invoker resolves to; a bare string is a result without `structured`. */
export type ActionInvocationOutput = string | ActionInvocationResult;

export interface StepExecution {
  /** the step's result, fed to the engine as `stepResult` for guard/postcondition evaluation. */
  result: JsonValue;
  /** audit actor record persisted on the run step. */
  actor: JsonValue;
  /**
   * Exit postcondition to apply when the STEP declares none (issue #1703). Set by an
   * effect whose result carries its own success flag — `webhook.post`, whose
   * `{ ok: false, status }` must not advance the graph like a delivered one. The
   * executor hands it to `nextStep`, which treats it as a default and never an
   * override; absent here, the engine's "absent ≡ always met" rule is unchanged.
   */
  defaultPostcondition?: Predicate;
  /**
   * ADR 0417 — the typed result of an action whose capability declares
   * `output_schema: workflowActionResult@1`. Stored with the step row (never in the
   * run context, which carries only its counts) and expired after the graph's
   * person-field retention.
   */
  typedResult?: StoredActionResult;
  /**
   * ADR 0438 — the labels this step adds to the run's set (an agent step's turn,
   * an action's system). Written with the step row in the same transaction.
   */
  addedLabels?: LabelSet;
  /**
   * ADR 0438 — a cause recorded on the step although it completed (a refused
   * `say`): the run goes on, and an unattended run's end opens an incident
   * (ADR 0419, owner decision 8b).
   */
  stepError?: ConductorRunError;
}

/** Per-call context the executor passes to effects (for session bucketing / tracing). */
export interface StepMeta {
  runId: string;
  /**
   * How this run was started. Present so an effect can tell a run that a HUMAN
   * or a schedule began from one a CHANNEL began — the two carry different
   * authority, and only the second one has an addressed bot whose permissions
   * the work must stay inside.
   *
   * Optional so every existing caller (preview, tests, the resume worker's
   * older shape) keeps compiling and keeps its current behaviour: absent means
   * "not channel-triggered", which is what those callers are.
   */
  triggerKind?: RunTriggerKind;
  /** The domain event that started the run (`teams.message.posted`, …), when
   *  it was an event/webhook trigger. Names WHICH channel, so the origin rule
   *  applies only to channels that actually carry an addressed bot. */
  triggerEventId?: string;
  /**
   * ADR 0435 — for a run a `workflow` trigger started: the channel origin its chain
   * carries (null when the chain did not begin on a channel). The origin rule applies
   * it at every agent step exactly as for the channel-triggered first run.
   */
  triggerOrigin?: WorkflowTriggerOrigin | null;
  /**
   * The run's workflow id. A `say` step's floor is derived from it: the target
   * conversation's ephemeral attachment must belong to THIS workflow. Optional
   * for the same back-compat reason as the fields above — preview runs and
   * tests have no workflow row, and a say there simply finds no floor.
   */
  workflowId?: string | null;
  /**
   * ADR 0424 §9 — the account (`users.id`) that saved the version this run
   * runs: the originator of an unattended run. Absent: not on record, so the
   * run holds no access scope.
   */
  publishedBy?: string | null;
  /**
   * #2217 — the step runs inside a draft preview (`previewRun`). An agent
   * effect then runs a real turn WITHOUT tools (`ChatTurnInput.toolsOff`),
   * keeps it out of the session transcript and graph, and neither publishes
   * a `say` nor shows a typing indicator: the rehearsal sees the answer the
   * live run would route on, and nobody in a chat sees anything (ADR 0043).
   */
  preview?: boolean;
  /**
   * ADR 0438 — the run's discretion label set when the step starts. Absent = a
   * run without a label record (from before conductor migration 0021): the step
   * runs by the rules in force before (no seeding, no egress checks).
   */
  runLabels?: LabelSet;
}

/**
 * The I/O side of step execution, injected into the run executor. Production wires real
 * agent runtime turns / connector actions (RealStepEffects); tests wire fakes. A preview (US8) runs
 * through the same effects with `StepMeta.preview` set.
 * This is the seam that lets the deterministic engine stay pure while the executor performs
 * side effects.
 */
export interface StepEffects {
  runAgentStep(step: Step, context: JsonObject, meta: StepMeta): Promise<StepExecution>;
  runActionStep(step: Step, context: JsonObject, meta: StepMeta): Promise<StepExecution>;
}

/**
 * First-slice default: deterministic, dependency-free execution that records the step and
 * returns a synthetic result. Proves the wiring (API → engine → persistence → audit) end to
 * end in the live kernel without an LLM or an installed connector. Real agent-turn and
 * connector-action execution replace these two methods in a later phase.
 */
export class StubStepEffects implements StepEffects {
  async runAgentStep(step: Step, _context: JsonObject, _meta: StepMeta): Promise<StepExecution> {
    return {
      result: { stub: true, kind: 'agent', agentId: step.agentId ?? null },
      actor: { kind: 'agent', agentId: step.agentId ?? null },
    };
  }

  async runActionStep(step: Step, _context: JsonObject, _meta: StepMeta): Promise<StepExecution> {
    return {
      result: { stub: true, kind: 'action', actionId: step.actionId ?? null },
      actor: { kind: 'action', actionId: step.actionId ?? null },
    };
  }
}
