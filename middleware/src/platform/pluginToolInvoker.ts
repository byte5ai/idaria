/**
 * Runs ONE plugin-registered tool by its id, outside a model turn: the
 * Conductor's action steps. (The canvas' `agentToolInvoker@1` used it too; it
 * is retired, #2508: the canvas runs its tools through `ctx.tools.invoke` for
 * the agent of the turn, ADR-0393.)
 *
 * Spec 2042 §5.10 — capability plugins register their tools with the kernel
 * (`ctx.tools.register`); the Conductor used to reach the toolkit of an agent
 * plugin instead, which the kernel no longer runs. Only a tool a plugin
 * registered is reachable (an entry with an owner and a handler); the kernel's
 * own native tools are not, they belong to a turn.
 */

import {
  nativeToolResultText,
  normalizeNativeToolResult,
  type NativeToolOutput,
  type NormalizedNativeToolResult,
} from '@idaria/plugin-api';

/** The slice of a native tool registration the invoker reads. */
export interface PluginToolEntry {
  readonly agentId?: string;
  readonly handler?: (input: unknown) => Promise<NativeToolOutput>;
}

export interface PluginToolLookup {
  get(name: string): PluginToolEntry | undefined;
}

/** The plugin that registered `toolId`, `undefined` for a kernel tool or an unknown id. */
export function pluginToolOwner(tools: PluginToolLookup, toolId: string): string | undefined {
  const entry = tools.get(toolId);
  return entry?.handler !== undefined ? entry.agentId : undefined;
}

/**
 * The tool's result text (a structured result's `output` plus its limit
 * note), or `undefined` when no plugin registered a tool of that id. A throw
 * from the handler propagates: the Conductor fails the step.
 */
export async function invokePluginTool(
  tools: PluginToolLookup,
  toolId: string,
  input: unknown,
): Promise<string | undefined> {
  const entry = tools.get(toolId);
  if (entry?.agentId === undefined || entry.handler === undefined) return undefined;
  return nativeToolResultText(await entry.handler(input));
}

/**
 * ADR 0417 — like {@link invokePluginTool}, but keeps the handler's
 * `structured` result next to its text, for a caller that reads it (the
 * Conductor's action steps). `undefined` when no plugin registered the id.
 */
export async function invokePluginToolResult(
  tools: PluginToolLookup,
  toolId: string,
  input: unknown,
): Promise<NormalizedNativeToolResult | undefined> {
  const entry = tools.get(toolId);
  if (entry?.agentId === undefined || entry.handler === undefined) return undefined;
  return normalizeNativeToolResult(await entry.handler(input));
}

/** ADR-0423 — the registry lookups the action path and the canvas read. */
export interface ActionToolLookup extends PluginToolLookup {
  /** Every registration, `conductor_only` tools included (the run executor). */
  getAction(name: string): PluginToolEntry | undefined;
  isConductorOnly(name: string): boolean;
}

/** ADR-0423 — which plugin's manifest declares an action id (exactly one, else none). */
export interface DeclaredActions {
  has(toolId: string): boolean;
  declaringPlugin(toolId: string): string | undefined;
}

/**
 * ADR-0423 — a Conductor action step runs the tool of the plugin whose
 * manifest declared the action, and no other: `undefined` (nothing runs) for
 * an id no plugin declares, one two plugins declare, or one registered by
 * another plugin or by the kernel. `getAction` is the one lookup that finds a
 * `conductor_only` tool; its handler then runs only inside this step's scope.
 */
export async function invokeDeclaredAction(
  tools: ActionToolLookup,
  actions: DeclaredActions,
  toolId: string,
  input: unknown,
): Promise<NormalizedNativeToolResult | undefined> {
  if (!actions.has(toolId)) return undefined;
  const declaring = actions.declaringPlugin(toolId);
  if (declaring === undefined || tools.getAction(toolId)?.agentId !== declaring) return undefined;
  return invokePluginToolResult({ get: (name) => tools.getAction(name) }, toolId, input);
}
