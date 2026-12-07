/**
 * #2511 (ADR-0393) — tool names the kernel registers itself and that a plugin
 * may not take through `ctx.tools.register` / `ctx.tools.registerHandler`.
 *
 * The kernel registers its own tools when the first agent is built and skips a
 * name that is already taken. A plugin that activates earlier could otherwise
 * register one of these names first, and the tool would then count as that
 * plugin's: `ctx.tools.invoke` refuses the agent-bound kernel tools by name and
 * the grant check classifies them by name, both assuming the kernel owns them.
 *
 * Only a bundled module registers such a name, because it provides the tool by
 * design (the memory providers register `memory`). Same rule as the services
 * the kernel decides by (`isBundledOnlyServiceName`).
 */

import { KERNEL_NATIVE_TOOL_NAMES, classifiedKernelToolNames } from '@idaria/orchestrator';

/** Every kernel tool name: the natives of the agent build and every classified kernel tool. */
export const RESERVED_KERNEL_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...KERNEL_NATIVE_TOOL_NAMES,
  ...classifiedKernelToolNames(),
]);

export function isReservedKernelToolName(name: string): boolean {
  return RESERVED_KERNEL_TOOL_NAMES.has(name);
}

/** Thrown when a plugin registers a kernel tool name; fails its activation like a duplicate name. */
export class ReservedKernelToolNameError extends Error {
  constructor(pluginId: string, toolName: string) {
    super(
      `ctx.tools.register('${toolName}'): plugin '${pluginId}' may not register this tool name — the kernel registers a tool of that name itself, and only a bundled module provides it`,
    );
    this.name = 'ReservedKernelToolNameError';
  }
}

/**
 * Refuse a kernel tool name unless the plugin is a bundled module. `bundled`
 * comes from the catalogue entry's origin, never from the plugin.
 */
export function assertMayRegisterToolName(pluginId: string, toolName: string, bundled: boolean): void {
  if (bundled || !isReservedKernelToolName(toolName)) return;
  throw new ReservedKernelToolNameError(pluginId, toolName);
}
