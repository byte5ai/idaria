/**
 * ADR 0438 — the turn of a conductor agent step.
 *
 * A run carries one label set (ADR 0019). The kernel runs an agent step's
 * ordinary `ChatAgent.chat()` inside the workflow-step scope; the step
 * agent's agent runtime reads the scope when it builds the turn's discretion
 * state and when the turn ends:
 *
 *  - the turn starts with the run's set, so every egress check inside it
 *    (an integration write, a consultation, a memory write) sees what the run
 *    carries, and what the turn stores keeps it;
 *  - the answer goes into the run, not to a room: the turn is not checked
 *    against people when it ends. The run checks where the answer leaves
 *    (a `say`, a human step, an action, a follow-up's agent step);
 *  - when the turn ends, what it keeps (`labelsToKeep`, ADR-0431's kept
 *    labels included) is handed back in `result.labels` for the step row.
 *
 * The arrangement a consultation run has (`consultationScope.ts`). A
 * module-private store (ADR 0442): a second copy of this package sees no scope
 * and fails closed. The scope opens only through the handle the kernel takes
 * once at boot ({@link installWorkflowStepTurns}, src/index.ts) and hands to
 * the run executor; the package index does not export the installer. A control
 * under ADR 0411, not isolation: in-process code can still import the module
 * by path before the kernel installs, and then the kernel's boot fails.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

import { unionLabels, type LabelSet } from './labels.js';
import { labelsToKeep, type DiscretionTurnState } from './turnLabels.js';

export interface WorkflowStepTurnScope {
  /** The step's agent: only its own turn takes the scope. */
  readonly agentSlug: string;
  /** The run's label set when the step starts. */
  readonly labels: LabelSet;
  /** Filled by the step agent's agent runtime when the turn ends. */
  readonly result: WorkflowStepTurnResult;
}

export interface WorkflowStepTurnResult {
  /** What the turn keeps; unset = the turn handed nothing back (fail closed at the caller). */
  labels?: LabelSet;
}

const workflowStepTurns = new AsyncLocalStorage<WorkflowStepTurnScope>();

/** The one opener of the workflow-step scope; the conductor's agent step effect holds it. */
export interface WorkflowStepTurnOpener {
  /** Run `fn` as the turn of the conductor agent step `scope` describes. */
  run<T>(scope: WorkflowStepTurnScope, fn: () => T): T;
}

let installed = false;

/**
 * Take the opener. Once per process: a second call throws, so code that
 * installs before the kernel makes the kernel's boot fail instead of sharing it.
 */
export function installWorkflowStepTurns(): WorkflowStepTurnOpener {
  if (installed) throw new Error('the workflow-step turn scope is already installed');
  installed = true;
  return Object.freeze({
    run: <T>(scope: WorkflowStepTurnScope, fn: () => T): T => workflowStepTurns.run(scope, fn),
  });
}

/** The scope of `agentSlug`'s turn, or undefined. */
export function workflowStepFor(agentSlug: string): WorkflowStepTurnScope | undefined {
  const scope = workflowStepTurns.getStore();
  return scope?.agentSlug === agentSlug ? scope : undefined;
}

/**
 * The turns a step started itself (and their fact check passes): only these
 * answer into the run. Another turn of the same agent that merely runs in the
 * step's async context (a channel turn it caused, a timer) keeps its own
 * guards; it still starts with the run's labels, which is only stricter.
 */
const stepTurns = new WeakMap<WorkflowStepTurnScope, WeakSet<DiscretionTurnState>>();

/** Record `state` as a turn of the step `agentSlug` is running, if one is. */
export function claimWorkflowStepTurn(agentSlug: string, state: DiscretionTurnState): void {
  const scope = workflowStepFor(agentSlug);
  if (!scope) return;
  const turns = stepTurns.get(scope) ?? new WeakSet<DiscretionTurnState>();
  turns.add(state);
  stepTurns.set(scope, turns);
}

/** True while `state` is a turn the conductor agent step of `agentSlug` started. */
export function isWorkflowStepRunOf(agentSlug: string, state: DiscretionTurnState | undefined): boolean {
  const scope = workflowStepFor(agentSlug);
  return scope !== undefined && state !== undefined && (stepTurns.get(scope)?.has(state) ?? false);
}

/**
 * Hand what the turn keeps back to the step. Unions with an earlier export of
 * the same step (a fact check pass), so a second pass never narrows the first.
 */
export async function exportWorkflowStepLabels(
  agentSlug: string,
  state: DiscretionTurnState | undefined,
): Promise<void> {
  const scope = workflowStepFor(agentSlug);
  if (!scope || !state) return;
  const kept = await labelsToKeep(state);
  scope.result.labels = scope.result.labels ? unionLabels(scope.result.labels, kept) : kept;
}
