// ADR 0435 — the declared `workflow` trigger: a workflow starts when a run of another
// workflow ends. Pure rules shared by `validate` (shape), the kernel's publish check
// (paths against the source graph) and the kernel's run-time router (the same paths
// against the version the ending run ran on).

import {
  REFUSED_TRIGGER_KINDS,
  WORKFLOW_TRIGGER_OUTCOMES,
  type Trigger,
  type ValidationError,
  type WorkflowGraph,
  type WorkflowTriggerOutcome,
} from './types.js';

/** At most this many `sourceWorkflows` per trigger. */
export const WORKFLOW_TRIGGER_MAX_SOURCES = 10;
/** At most this many `pass` entries per trigger. */
export const WORKFLOW_TRIGGER_MAX_PASS = 10;
/** A passed string value may be at most this long; a longer one is left out, never cut. */
export const WORKFLOW_TRIGGER_PASS_MAX_CHARS = 1_000;
/** A `pass` key: an identifier. No dots, no `__proto__`-style surprises in `ctx.input`. */
const WORKFLOW_TRIGGER_PASS_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** True for a key `pass` may write into the follow-up's `input` (`__proto__` never). */
export function isWorkflowTriggerPassKey(key: string): boolean {
  return WORKFLOW_TRIGGER_PASS_KEY.test(key) && key !== '__proto__';
}
/** Follow-ups after the first run of a chain. A run at this depth starts none. */
export const WORKFLOW_TRIGGER_MAX_DEPTH = 3;

/** Run-context roots that hold an agent dialogue; never mapped into a follow-up. */
const TRANSCRIPT_ROOTS: ReadonlySet<string> = new Set(['transcript', 'transcriptText']);

/** The outcomes a `workflow` trigger follows; absent means `completed` only. */
export function workflowTriggerOutcomes(trigger: Trigger): readonly WorkflowTriggerOutcome[] {
  return trigger.outcomes && trigger.outcomes.length > 0 ? trigger.outcomes : ['completed'];
}

/**
 * Why a `pass` path may not cross into a follow-up, or null when it may.
 *
 * `transcript` — the path reads the agent dialogue (`transcript`, `transcriptText`).
 * `agent_output` — the path reads `steps.<id>` of an AGENT step of `sourceGraph`. The
 * router applies this only to a legacy source run without a label record: such a run's
 * context does not carry the agent's turn labels (ADR 0019), so its answer stays in its
 * run. A labelled run passes it, and the follow-up inherits the labels (CON-30). Without
 * a graph only the transcript rule applies.
 */
export function passPathRefusal(path: string, sourceGraph?: WorkflowGraph): 'transcript' | 'agent_output' | null {
  const [root, stepId] = path.split('.');
  if (root !== undefined && TRANSCRIPT_ROOTS.has(root)) return 'transcript';
  if (root !== 'steps' || !sourceGraph) return null;
  // `steps` alone, or `steps.<agent step>…`: either reads an agent's answer.
  if (stepId === undefined) return sourceGraph.steps.some((s) => s.kind === 'agent') ? 'agent_output' : null;
  return sourceGraph.steps.some((s) => s.id === stepId && s.kind === 'agent') ? 'agent_output' : null;
}

/** The sentence `unsupported_trigger_kind` carries, naming what to use instead. */
function refusedKindMessage(trigger: Trigger): string {
  const instead =
    trigger.kind === 'channel'
      ? "use an 'event' trigger on the channel's event (for example 'teams.message.posted')"
      : "agents start curated ephemeral patterns only; use 'manual', 'event', 'cron' or 'workflow'";
  return `trigger '${trigger.id}' has kind '${trigger.kind}', which never starts a run and is not accepted in a new version: ${instead}`;
}

const WORKFLOW_ONLY_FIELDS = ['sourceWorkflows', 'outcomes', 'pass'] as const;
const NOT_ON_WORKFLOW_FIELDS = ['eventId', 'cron', 'timezone'] as const;

/** Structural errors of one `sourceWorkflows` list. */
function sourceErrors(trigger: Trigger, knownSlugs: readonly string[] | undefined): ValidationError[] {
  const sources: unknown = trigger.sourceWorkflows;
  const invalid = (message: string): ValidationError => ({
    code: 'invalid_workflow_trigger',
    message: `workflow trigger '${trigger.id}' ${message}`,
    nodeIds: [trigger.id],
  });
  if (!Array.isArray(sources) || sources.length === 0) return [invalid('needs sourceWorkflows (1 to 10 workflow slugs)')];
  if (sources.length > WORKFLOW_TRIGGER_MAX_SOURCES) {
    return [invalid(`names ${sources.length} sourceWorkflows; at most ${WORKFLOW_TRIGGER_MAX_SOURCES} are allowed`)];
  }
  const errors: ValidationError[] = [];
  const seen = new Set<string>();
  for (const slug of sources as unknown[]) {
    if (typeof slug !== 'string' || slug.trim() === '' || slug !== slug.trim()) {
      errors.push(invalid('has an empty or padded sourceWorkflows entry'));
      continue;
    }
    if (/[*?]/.test(slug)) {
      errors.push(invalid(`names '${slug}': sourceWorkflows take exact slugs, no pattern`));
      continue;
    }
    if (seen.has(slug)) {
      errors.push(invalid(`names '${slug}' twice`));
      continue;
    }
    seen.add(slug);
    if (knownSlugs && !knownSlugs.includes(slug)) {
      errors.push({
        code: 'unknown_workflow_ref',
        message: `workflow trigger '${trigger.id}' names workflow '${slug}', which does not exist`,
        nodeIds: [trigger.id],
      });
    }
  }
  return errors;
}

function outcomeErrors(trigger: Trigger): ValidationError[] {
  if (trigger.outcomes === undefined) return [];
  const outcomes: unknown = trigger.outcomes;
  const ok =
    Array.isArray(outcomes) &&
    outcomes.length > 0 &&
    new Set(outcomes).size === outcomes.length &&
    outcomes.every((o) => (WORKFLOW_TRIGGER_OUTCOMES as readonly unknown[]).includes(o));
  return ok
    ? []
    : [{
        code: 'invalid_workflow_trigger',
        message: `workflow trigger '${trigger.id}' has outcomes ${JSON.stringify(outcomes)}; use a non-empty subset of 'completed', 'failed' (a cancelled run starts nothing)`,
        nodeIds: [trigger.id],
      }];
}

function passErrors(trigger: Trigger): ValidationError[] {
  if (trigger.pass === undefined) return [];
  const invalid = (message: string): ValidationError => ({
    code: 'invalid_workflow_trigger',
    message: `workflow trigger '${trigger.id}' ${message}`,
    nodeIds: [trigger.id],
  });
  const entries = Object.entries(trigger.pass);
  if (entries.length > WORKFLOW_TRIGGER_MAX_PASS) {
    return [invalid(`passes ${entries.length} fields; at most ${WORKFLOW_TRIGGER_MAX_PASS} are allowed`)];
  }
  const errors: ValidationError[] = [];
  for (const [key, path] of entries) {
    if (key.trim() === '' || typeof path !== 'string' || path.trim() === '') {
      errors.push(invalid(`has an empty pass key or path ('${key}')`));
      continue;
    }
    if (!isWorkflowTriggerPassKey(key)) {
      errors.push(invalid(`has pass key '${key}'; a key is a plain name (letters, digits, '_', not starting with a digit)`));
      continue;
    }
    if (passPathRefusal(path) === 'transcript') {
      errors.push(invalid(`passes '${path}' as '${key}': the agent transcript never crosses into another workflow`));
    }
  }
  return errors;
}

/**
 * ADR 0435 — the trigger checks `validate` runs: `channel` and `agent` refused, a
 * `workflow` trigger's fields, and the workflow-only fields kept off the other kinds.
 * The source workflow's own graph (agent-step paths), the own slug, the ephemeral
 * prefix and cycles across workflows are the kernel's publish check.
 */
export function triggerKindErrors(trigger: Trigger, knownSlugs: readonly string[] | undefined): ValidationError[] {
  if ((REFUSED_TRIGGER_KINDS as readonly string[]).includes(trigger.kind)) {
    return [{ code: 'unsupported_trigger_kind', message: refusedKindMessage(trigger), nodeIds: [trigger.id] }];
  }
  const errors: ValidationError[] = [];
  if (trigger.kind !== 'workflow') {
    for (const field of WORKFLOW_ONLY_FIELDS) {
      if (trigger[field] !== undefined) {
        errors.push({
          code: 'invalid_workflow_trigger',
          message: `${trigger.kind} trigger '${trigger.id}' carries '${field}', which only a workflow trigger can use`,
          nodeIds: [trigger.id],
        });
      }
    }
    return errors;
  }
  for (const field of NOT_ON_WORKFLOW_FIELDS) {
    if (trigger[field] !== undefined) {
      errors.push({
        code: 'invalid_workflow_trigger',
        message: `workflow trigger '${trigger.id}' carries '${field}', which a workflow trigger cannot use`,
        nodeIds: [trigger.id],
      });
    }
  }
  errors.push(...sourceErrors(trigger, knownSlugs), ...outcomeErrors(trigger), ...passErrors(trigger));
  return errors;
}
