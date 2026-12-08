/**
 * ADR 0430 — columns a plugin declares not personal
 * (`ToolRegistrationOptions.nonPersonalFields`), on the field-classification
 * page.
 *
 * A declaration is a PROPOSAL. Nothing here writes the setting by itself and
 * the Privacy Shield never reads a declaration: a declared column stays
 * masked until an admin takes the plugin's declaration over
 * (`POST /declared/:pluginId/accept`, a bulk batch with decision basis
 * `plugin_declared`, undoable like every bulk accept).
 *
 *   - The page marks a declared field (`plugin_declared` reason, the item's
 *     `declaredBy`). Its status stays the classifier's.
 *   - Taking a declaration over applies only fields whose live status is
 *     `suggested` or `needs_clarification`. A field the classifier rates
 *     personal is never taken over in bulk: the admin releases it one by one
 *     with an explicit override (`POST /:id/decision`, `override: true`). An
 *     admin's reject / keep masked and a revoked auto-approval stand.
 *   - A later plugin version that no longer declares a column it declared
 *     before does not take the admin's approval back silently, and does not
 *     keep it silently either: the field shows `confirmed_conflict` with
 *     `declaration_withdrawn` until the admin acknowledges (`confirm`) or
 *     reverts it. Only while the tool is registered: a deactivated plugin
 *     says nothing about its columns.
 *   - A column the plugin also lists in `piiFields` is never proposed — the
 *     shield masks it whatever the setting says.
 */

import type { ToolPIIField } from '@idaria/plugin-api';

import type { FieldReason, FieldStatus } from './engine.js';
import type { CandidateDecision, FieldCandidate } from './store.js';

/** Most entries of one tool's declaration that count. */
export const MAX_DECLARED_FIELDS = 200;
/** Longest declared column name that counts. */
export const MAX_DECLARED_FIELD_LENGTH = 200;
/** Characters a declared column must not hold: they belong to the setting's
 *  grammar (separators, `:` and `/` of a scoped entry) or to a nested path,
 *  or are control / format characters (bidi overrides, zero-width). */
const FORBIDDEN_IN_COLUMN = /[[\],;:/\p{Cc}\p{Cf}]/u;
const TRAILING_INDEX = /\[\d+\]$/u;

/** One registered tool's declaration. */
export interface ToolDeclaration {
  /** The plugin (agent id) that registered the tool. */
  readonly pluginId: string;
  /** The declared columns that count, without the tool's `piiFields`. */
  readonly fields: ReadonlySet<string>;
}

/** The declaration of the tool registered under `toolName`, if any. A tool
 *  that is not registered (plugin inactive) has none. */
export type DeclarationLookup = (toolName: string) => ToolDeclaration | undefined;

/** What the kernel's tool registry exposes about a registration. */
export interface DeclaringToolEntry {
  readonly name: string;
  readonly agentId?: string;
  readonly nonPersonalFields?: readonly unknown[];
  readonly piiFields?: readonly ToolPIIField[];
}

export interface DeclaringToolSource {
  get(name: string): DeclaringToolEntry | undefined;
  listEntries(): readonly DeclaringToolEntry[];
}

/** The row columns a tool's `piiFields` name (same reading as the shield's
 *  `declaredPiiColumns`, without an envelope): `[].x`, `x`, `x[0]`, and the
 *  `<items>[].x` form's last segment. */
function piiColumnsOf(fields: readonly ToolPIIField[] | undefined): Set<string> {
  const columns = new Set<string>();
  for (const field of fields ?? []) {
    if (typeof field?.path !== 'string') continue;
    const path = field.path.trim().replace(TRAILING_INDEX, '');
    const lastRows = path.lastIndexOf('[].');
    const column = lastRows >= 0 ? path.slice(lastRows + 3) : path;
    if (column.length > 0 && !column.includes('[')) columns.add(column);
  }
  return columns;
}

/**
 * The columns of a declaration that count: strings naming one column
 * (trimmed, at most `MAX_DECLARED_FIELD_LENGTH`, none of `FORBIDDEN_IN_COLUMN`),
 * at most `MAX_DECLARED_FIELDS` entries read, minus the tool's own `piiFields`.
 */
export function declaredColumns(
  fields: readonly unknown[] | undefined,
  piiFields?: readonly ToolPIIField[],
): ReadonlySet<string> {
  const pii = piiColumnsOf(piiFields);
  const out = new Set<string>();
  for (const raw of (Array.isArray(fields) ? fields : []).slice(0, MAX_DECLARED_FIELDS)) {
    if (typeof raw !== 'string') continue;
    const column = raw.trim();
    if (
      column.length === 0 ||
      column.length > MAX_DECLARED_FIELD_LENGTH ||
      FORBIDDEN_IN_COLUMN.test(column) ||
      pii.has(column)
    ) {
      continue;
    }
    out.add(column);
  }
  return out;
}

/**
 * The declaration of a registered plugin tool — empty when it declares
 * nothing (or nothing that counts), so a version that drops every column
 * still flags what was taken over. A kernel tool (no agent id) and a tool
 * that is not registered have none.
 */
function declarationOf(entry: DeclaringToolEntry | undefined): ToolDeclaration | undefined {
  if (entry?.agentId === undefined) return undefined;
  return {
    pluginId: entry.agentId,
    fields: declaredColumns(entry.nonPersonalFields, entry.piiFields),
  };
}

/** A lookup over the kernel's tool registry, read live on every call. */
export function declarationLookupFrom(source: DeclaringToolSource): DeclarationLookup {
  return (toolName) => declarationOf(source.get(toolName));
}

/** Every plugin with at least one tool that declares a column: its
 *  declaring tools and their columns. */
export function declaringPlugins(
  source: DeclaringToolSource,
): Map<string, { tools: Map<string, ReadonlySet<string>> }> {
  const out = new Map<string, { tools: Map<string, ReadonlySet<string>> }>();
  for (const entry of source.listEntries()) {
    const declaration = declarationOf(entry);
    if (declaration === undefined || declaration.fields.size === 0) continue;
    const plugin = out.get(declaration.pluginId) ?? {
      tools: new Map<string, ReadonlySet<string>>(),
    };
    plugin.tools.set(entry.name, declaration.fields);
    out.set(declaration.pluginId, plugin);
  }
  return out;
}

/** The plugin that declares the candidate's column, if one does. */
export function declaringPluginOf(
  candidate: FieldCandidate,
  lookup: DeclarationLookup | undefined,
): string | null {
  const declaration = lookup?.(candidate.toolName);
  return declaration?.fields.has(candidate.fieldPath) === true ? declaration.pluginId : null;
}

/**
 * The live status with the declaration and the decision's basis laid over
 * it (see the header): `plugin_declared` on a declared field; a field taken
 * over from a declaration that no longer names it → `confirmed_conflict`
 * with `declaration_withdrawn`; a field released by an override keeps
 * `confirmed` with `operator_override` first.
 */
export function withDeclaration(
  shown: { status: FieldStatus; reasons: readonly FieldReason[] },
  candidate: FieldCandidate,
  lookup: DeclarationLookup | undefined,
  decision: CandidateDecision | null = candidate.decision,
): { status: FieldStatus; reasons: readonly FieldReason[] } {
  const declaration = lookup?.(candidate.toolName);
  const declared = declaration?.fields.has(candidate.fieldPath) === true;
  let reasons: readonly FieldReason[] = declared
    ? [...shown.reasons, { code: 'plugin_declared', pluginId: declaration!.pluginId }]
    : shown.reasons;
  const ownConfirm =
    decision?.action === 'confirm' && decision.fingerprint === candidate.fingerprint;
  if (
    shown.status === 'confirmed' &&
    ownConfirm &&
    decision?.basis === 'plugin_declared' &&
    declaration !== undefined &&
    !declared
  ) {
    return {
      status: 'confirmed_conflict',
      reasons: [{ code: 'declaration_withdrawn', pluginId: declaration.pluginId }, ...reasons],
    };
  }
  if (shown.status === 'confirmed' && ownConfirm && decision?.basis === 'operator_override') {
    reasons = [{ code: 'operator_override' }, ...reasons];
  }
  return { status: shown.status, reasons };
}
