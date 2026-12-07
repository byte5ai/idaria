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

import { nativeToolResultText, type NativeToolOutput } from '@idaria/plugin-api';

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
 * note), or `undefined` when no plugin registered a tool of that id. A throw from the handler propagates: the
 * Conductor fails the step.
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
