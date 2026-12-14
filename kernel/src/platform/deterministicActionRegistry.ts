/**
 * Deterministic-action capability registry (declare → resolve → derive).
 *
 * The sibling of {@link ./canvasOutputRegistry.ts}. Where `canvas_output: true`
 * authorises a tool to EMIT a canvas surface, `deterministic_action: true`
 * declares that a tool's result is FULLY determined by the plugin — there is
 * nothing for a model to decide. When a structured canvas action names such a
 * tool, the @idaria/ui-orchestrator dispatches it DIRECTLY (no skeleton, no helper
 * LLM turn) and synthesises its sentinel straight into surface events.
 *
 * This is the generic contract behind "an agent can ship its own deterministic
 * UI": a saved-page recall, a status flip, a stored list view all declare
 * `deterministic_action: true` and become instant. Data-driven agents simply
 * don't declare it and keep using the compose/skeleton path ("the real magic"
 * of idaria UI — the model decides the shape from the data).
 *
 * Deny-by-default is preserved: a tool reaches the fast-lane ONLY when it both
 * declares `deterministic_action: true` here AND remains canvas-output
 * authorised for its sentinel to resolve. Registration is automatic per
 * manifest; the agent runtime's `deterministic_action_tools` config field stays
 * as an administrator override on top.
 */

export interface DeterministicActionLookup {
  has(toolName: string): boolean;
}

/** ADR 0417 — tool id → the result schema its capability declares (`output_schema`). */
export type ActionOutputSchemas = Readonly<Record<string, string>>;

export class DeterministicActionRegistry implements DeterministicActionLookup {
  private readonly byPlugin = new Map<string, ReadonlySet<string>>();
  private readonly schemasByPlugin = new Map<string, ActionOutputSchemas>();

  register(pluginId: string, toolIds: readonly string[], outputSchemas: ActionOutputSchemas = {}): void {
    if (toolIds.length === 0) {
      this.unregister(pluginId);
      return;
    }
    this.byPlugin.set(pluginId, new Set(toolIds));
    // Only for a tool this plugin registers as an action: a schema never widens the set.
    this.schemasByPlugin.set(
      pluginId,
      Object.fromEntries(Object.entries(outputSchemas).filter(([id]) => toolIds.includes(id))),
    );
  }

  unregister(pluginId: string): void {
    this.byPlugin.delete(pluginId);
    this.schemasByPlugin.delete(pluginId);
  }

  /** ADR 0417 — the declared result schema of an action, e.g. `workflowActionResult@1`. */
  outputSchema(toolName: string): string | undefined {
    for (const [pluginId, ids] of this.byPlugin) {
      if (ids.has(toolName)) return this.schemasByPlugin.get(pluginId)?.[toolName];
    }
    return undefined;
  }

  /**
   * ADR-0423 — the plugin whose manifest declares `toolName` as an action, when
   * exactly one does. An action step runs that plugin's tool and no other
   * plugin's tool of the same name.
   */
  declaringPlugin(toolName: string): string | undefined {
    let found: string | undefined;
    for (const [pluginId, ids] of this.byPlugin) {
      if (!ids.has(toolName)) continue;
      if (found !== undefined) return undefined;
      found = pluginId;
    }
    return found;
  }

  has(toolName: string): boolean {
    for (const ids of this.byPlugin.values()) {
      if (ids.has(toolName)) return true;
    }
    return false;
  }

  list(): string[] {
    const out = new Set<string>();
    for (const ids of this.byPlugin.values()) {
      for (const id of ids) out.add(id);
    }
    return [...out].sort();
  }
}

/**
 * Extracts the capability ids that declare `deterministic_action: true` from a
 * raw manifest document. Tolerant by design (mirrors the loader's permissive
 * capability handling): anything that is not an object with a string `id` and a
 * literal `deterministic_action: true` is ignored.
 */
export function deterministicActionToolIds(manifest: unknown): string[] {
  if (typeof manifest !== 'object' || manifest === null) return [];
  const caps = (manifest as Record<string, unknown>)['capabilities'];
  if (!Array.isArray(caps)) return [];
  const ids: string[] = [];
  for (const cap of caps) {
    if (typeof cap !== 'object' || cap === null) continue;
    const rec = cap as Record<string, unknown>;
    if (
      rec['deterministic_action'] === true &&
      typeof rec['id'] === 'string' &&
      rec['id'].length > 0
    ) {
      ids.push(rec['id']);
    }
  }
  return ids;
}

/**
 * ADR 0417 — `output_schema` of every capability that declares
 * `deterministic_action: true` and a non-empty string `output_schema`. Which
 * schemas the kernel understands is the caller's business; an unknown one is
 * carried and refused where the result is read.
 */
export function deterministicActionOutputSchemas(manifest: unknown): Record<string, string> {
  if (typeof manifest !== 'object' || manifest === null) return {};
  const caps = (manifest as Record<string, unknown>)['capabilities'];
  if (!Array.isArray(caps)) return {};
  const out: Record<string, string> = {};
  for (const cap of caps) {
    if (typeof cap !== 'object' || cap === null) continue;
    const rec = cap as Record<string, unknown>;
    const id = rec['id'];
    const schema = rec['output_schema'];
    if (rec['deterministic_action'] === true && typeof id === 'string' && id.length > 0 && typeof schema === 'string' && schema.length > 0) {
      out[id] = schema;
    }
  }
  return out;
}
