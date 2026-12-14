// ADR 0463 — the names a graph or a template manifest carried before a named
// set of people became a `group` in code. The cut is hard: nothing here reads
// the old form. A graph or manifest that still uses it is refused with a code
// and a message that say what to write instead, so the author of a plugin
// template does not have to guess from a bare shape error.
import type { ValidationError } from './types.js';

/** The principal kind and slot spelling of the time before ADR 0463. */
const RETIRED_PRINCIPAL_KIND = 'role';
const RETIRED_SLOT_KIND = 'roles';
const RETIRED_SLOT_PREFIX = 'slot:role:';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stepsOf(graph: unknown): Record<string, unknown>[] {
  if (!isRecord(graph) || !Array.isArray(graph['steps'])) return [];
  return graph['steps'].filter(isRecord);
}

/**
 * Errors for a graph whose human steps still name a principal of kind `role`
 * or a `slot:role:<key>` placeholder. Runs on arbitrary JSON, before the shape
 * gate, and never throws.
 */
export function retiredGraphNameErrors(graph: unknown): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const step of stepsOf(graph)) {
    const id = typeof step['id'] === 'string' ? step['id'] : '?';
    const human = step['human'];
    const principal = isRecord(human) ? human['principal'] : undefined;
    if (!isRecord(principal)) continue;
    if (principal['kind'] === RETIRED_PRINCIPAL_KIND) {
      errors.push({
        code: 'retired_principal_kind',
        message: `step '${id}' names a principal of kind 'role'. The kind is 'group' now (ADR 0463): write { kind: 'group', ref: <group key> }.`,
        nodeIds: [id],
      });
    }
    if (typeof principal['ref'] === 'string' && principal['ref'].startsWith(RETIRED_SLOT_PREFIX)) {
      errors.push({
        code: 'retired_principal_kind',
        message: `step '${id}' uses the placeholder '${principal['ref']}'. The placeholder is 'slot:group:<key>' now (ADR 0463).`,
        nodeIds: [id],
      });
    }
  }
  return errors;
}

/** Errors for a template manifest that still declares `slots.roles`. */
export function retiredManifestNameErrors(manifest: unknown): ValidationError[] {
  const slots = isRecord(manifest) ? manifest['slots'] : undefined;
  if (!isRecord(slots) || slots[RETIRED_SLOT_KIND] === undefined) return [];
  return [
    {
      code: 'template_retired_slot_kind',
      message: "template manifest declares 'slots.roles'. The slot kind is 'groups' now (ADR 0463): rename it to 'slots.groups' and its placeholders to 'slot:group:<key>'.",
      nodeIds: [],
    },
  ];
}
