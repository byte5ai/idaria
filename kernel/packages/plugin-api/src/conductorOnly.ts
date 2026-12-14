/**
 * ADR-0423 — a capability in `manifest.yaml` may declare
 * `conductor_only: true`: the kernel runs its tool as the action of a
 * Conductor step and through nothing else (no agent, no `ctx.tools.invoke`,
 * no canvas action, no tool server).
 *
 * ```yaml
 * capabilities:
 *   - id: "pleo_receipts_send_reminders"
 *     deterministic_action: true
 *     conductor_only: true
 * ```
 *
 * The kernel reads the manifest of the plugin that registers the tool, before
 * `activate()`. Rules, each of which fails the plugin's activation (the loader
 * never drops a restriction it cannot read):
 *  - the value is a boolean;
 *  - `true` needs `deterministic_action: true` on the same capability;
 *  - `true` excludes `canvas_output: true`.
 *
 * Absent means `false`. A plugin that declares it sets its minimum kernel in
 * `compat` to a release that enforces it and keeps its own refusal in the
 * handler until then.
 */

/** Refusal code the kernel uses for a `conductor_only` tool reached any other way. */
export const CONDUCTOR_ONLY_REFUSAL_CODE = 'conductor_only' as const;

/** The result of {@link readConductorOnlyDeclarations}. */
export interface ConductorOnlyDeclarations {
  /** Capability ids that declare `conductor_only: true` validly. */
  readonly ids: readonly string[];
  /** One message per invalid declaration, naming the capability. Non-empty = refuse activation. */
  readonly errors: readonly string[];
}

const capabilityLabel = (rec: Record<string, unknown>, index: number): string =>
  typeof rec['id'] === 'string' && rec['id'] !== '' ? `'${rec['id']}'` : `#${String(index)}`;

/** Reads every capability's `conductor_only` from a raw manifest document. */
export function readConductorOnlyDeclarations(manifest: unknown): ConductorOnlyDeclarations {
  if (typeof manifest !== 'object' || manifest === null) return { ids: [], errors: [] };
  const caps = (manifest as Record<string, unknown>)['capabilities'];
  if (!Array.isArray(caps)) return { ids: [], errors: [] };
  const ids: string[] = [];
  const errors: string[] = [];
  caps.forEach((cap: unknown, index: number) => {
    if (typeof cap !== 'object' || cap === null) return;
    const rec = cap as Record<string, unknown>;
    if (!('conductor_only' in rec) || rec['conductor_only'] === undefined) return;
    const value = rec['conductor_only'];
    const label = capabilityLabel(rec, index);
    if (typeof value !== 'boolean') {
      errors.push(`capability ${label}: conductor_only must be true or false`);
      return;
    }
    if (!value) return;
    if (typeof rec['id'] !== 'string' || rec['id'] === '') {
      errors.push(`capability ${label}: conductor_only needs a capability id`);
      return;
    }
    if (rec['deterministic_action'] !== true) {
      errors.push(`capability ${label}: conductor_only needs deterministic_action: true`);
      return;
    }
    if (rec['canvas_output'] === true) {
      errors.push(`capability ${label}: conductor_only excludes canvas_output: true`);
      return;
    }
    ids.push(rec['id']);
  });
  return { ids: Object.freeze(ids), errors: Object.freeze(errors) };
}
