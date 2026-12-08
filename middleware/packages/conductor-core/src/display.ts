// ADR 0417 — display metadata of a workflow graph (step `label` / `description` /
// `phase`, transition `label`, graph `phases`) and the person-field retention of typed run results.
//
// Display fields are for people reading the canvas and the run view. The engine
// (`nextStep`) and the kernel's executor never read them (ADR 0131); validation only
// keeps them coherent (a step's phase names a declared phase, texts are not empty).

import { localizedTextProblem } from './localizedText.js';
import type { ValidationError, WorkflowGraph } from './types.js';

/** Default for `WorkflowRetention.personalDataDays` (owner decision 2026-12-08). */
export const DEFAULT_PERSONAL_DATA_RETENTION_DAYS = 90;
/** Upper bound for `WorkflowRetention.personalDataDays` (one year). */
export const MAX_PERSONAL_DATA_RETENTION_DAYS = 365;

/** The person-field retention of a graph in days, defaulted when absent or invalid. */
export function personalDataRetentionDays(graph: Pick<WorkflowGraph, 'retention'>): number {
  const days = graph.retention?.personalDataDays;
  return typeof days === 'number' &&
    Number.isInteger(days) &&
    days >= 1 &&
    days <= MAX_PERSONAL_DATA_RETENTION_DAYS
    ? days
    : DEFAULT_PERSONAL_DATA_RETENTION_DAYS;
}

/**
 * Coherence of the display metadata: unique phase ids, every `step.phase` names a
 * declared phase, and every label/description is valid LocalizedText. The shape gate
 * (schema.ts) has already checked types and the retention range.
 */
export function displayErrors(graph: WorkflowGraph): ValidationError[] {
  const errors: ValidationError[] = [];
  const phaseIds = new Set<string>();
  const duplicates = new Set<string>();
  for (const phase of graph.phases ?? []) {
    if (phaseIds.has(phase.id)) duplicates.add(phase.id);
    phaseIds.add(phase.id);
    const problem = localizedTextProblem(phase.label) ?? optionalTextProblem(phase.description);
    if (problem) {
      errors.push({ code: 'invalid_display_text', message: `phase '${phase.id}' text ${problem}`, nodeIds: [phase.id] });
    }
  }
  if (duplicates.size > 0) {
    const ids = [...duplicates];
    errors.push({ code: 'duplicate_phase_id', message: `duplicate phase id(s): ${ids.join(', ')}`, nodeIds: ids });
  }
  for (const step of graph.steps) {
    if (step.phase !== undefined && !phaseIds.has(step.phase)) {
      errors.push({
        code: 'unknown_phase_ref',
        message: `step '${step.id}' names phase '${step.phase}', which graph.phases does not declare`,
        nodeIds: [step.id],
      });
    }
    const problem = optionalTextProblem(step.label) ?? optionalTextProblem(step.description);
    if (problem) {
      errors.push({ code: 'invalid_display_text', message: `step '${step.id}' label/description ${problem}`, nodeIds: [step.id] });
    }
  }
  for (const transition of graph.transitions) {
    const problem = optionalTextProblem(transition.label);
    if (problem) {
      errors.push({ code: 'invalid_display_text', message: `transition '${transition.id}' label ${problem}`, nodeIds: [transition.id] });
    }
  }
  return errors;
}

function optionalTextProblem(value: unknown): string | null {
  return value === undefined ? null : localizedTextProblem(value);
}
