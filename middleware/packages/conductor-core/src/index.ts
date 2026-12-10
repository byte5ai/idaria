// @idaria/conductor-core — pure, I/O-free Conductor engine (US1).
// Sibling of @idaria/canvas-core (byte5ai/idaria-ui-support): deterministic workflow-graph validation + advancement.

export * from './types.js';
export { evaluatePredicate, resolvePath } from './predicate.js';
export { conductorGraphSchema, validateGraphShape, type ShapeResult } from './schema.js';
export { canonicalTimeZone, validate } from './validate.js';
export {
  isWorkflowTriggerPassKey,
  passPathRefusal,
  triggerKindErrors,
  workflowTriggerOutcomes,
  WORKFLOW_TRIGGER_MAX_DEPTH,
  WORKFLOW_TRIGGER_MAX_PASS,
  WORKFLOW_TRIGGER_MAX_SOURCES,
  WORKFLOW_TRIGGER_PASS_MAX_CHARS,
} from './workflowTrigger.js';
// #2639 — a human response is checked against the step's responseSchema.
export { checkHumanResponse, responseSchemaProblem, type HumanResponseCheck } from './responseSchema.js';
export {
  DEFAULT_PERSONAL_DATA_RETENTION_DAYS,
  MAX_PERSONAL_DATA_RETENTION_DAYS,
  personalDataRetentionDays,
} from './display.js';
export { nextStep, type NextStepOptions } from './engine.js';
export { parseIsoDurationMs } from './duration.js';
export {
  extractSlotRefs,
  missingSlotMappings,
  applyTemplateSlots,
  checkTemplateManifest,
  resolveLocalizedText,
  templateManifestVersion,
  inferTemplateManifest,
  type InferTemplateOptions,
} from './template.js';
export {
  extractTextSlotRefs,
  TEXT_SLOT_PREFIX,
  type TemplateTextSlotRef,
} from './textSlots.js';
// #1709 — the run-context token grammar, shared with the kernel's renderer so the
// authoring check and the runtime substitution can never disagree about what a token is.
export { isTemplateExpression, runTokenMatcher } from './runTokens.js';
// ADR 0416 — value slots of a template (duration, schedule, number, choice, person): the
// declaration and mapping contract; substitution follows with the implementation.
export {
  DIRECTORY_PERSON_PREFIX,
  VALUE_SLOT_FIELDS,
  VALUE_SLOT_PREFIX,
  type TemplateChoiceSlot,
  type TemplateDurationSlot,
  type TemplateNumberSlot,
  type TemplatePersonSlot,
  type TemplateScheduleSlot,
  type TemplateScheduleValue,
  type TemplateSlotValue,
  type TemplateValueSlot,
  type TemplateValueSlotMapping,
  type TemplateValueSlotProblem,
  type TemplateValueSlotType,
} from './templateValueSlots.js';
