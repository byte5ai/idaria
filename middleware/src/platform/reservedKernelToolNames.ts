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
 * Only the bundled module that provides such a tool by design registers its
 * name ({@link BUNDLED_KERNEL_TOOL_PROVIDERS}). "Bundled" is the catalogue
 * origin, as for the services the kernel decides by (`isBundledOnlyServiceName`).
 *
 * #2554 — the kernel also builds tool names at runtime and registers them
 * under the same rule (a taken name is skipped): the helper tools `ask_<slug>`
 * with their deferred `ask_<slug>_start` / `_status` / `_list`
 * (`helperToolName`, `createLongRunningSubAgentTool`) and the MCP tools
 * `mcp__<server>__<tool>` (`mcpNativeToolName`). Which names exist depends on
 * the agents and MCP servers of the moment, so these are reserved by shape
 * ({@link RESERVED_KERNEL_TOOL_NAME_PREFIXES}), for every plugin.
 */

import {
  KERNEL_NATIVE_TOOL_NAMES,
  PLUGIN_PROVIDED_EXEMPT_TOOLS,
  classifiedKernelToolNames,
} from '@idaria/orchestrator';

/**
 * Every reserved tool name: the natives of the agent build, every classified
 * kernel tool, and the tools of bundled plugins the Privacy Shield exempts
 * (`PLUGIN_PROVIDED_EXEMPT_TOOLS`), which it trusts by name and provider.
 */
export const RESERVED_KERNEL_TOOL_NAMES: ReadonlySet<string> = new Set([
  ...KERNEL_NATIVE_TOOL_NAMES,
  ...classifiedKernelToolNames(),
  ...PLUGIN_PROVIDED_EXEMPT_TOOLS.keys(),
]);

/**
 * Reserved tool name → the bundled modules that provide it by design: the
 * memory providers register the `memory` handler, and each Privacy-Shield
 * exempt plugin tool its provider.
 */
export const BUNDLED_KERNEL_TOOL_PROVIDERS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['memory', new Set(['@idaria/memory', '@idaria/memory-postgres'])],
  ...[...PLUGIN_PROVIDED_EXEMPT_TOOLS].map(([name, provider]): [string, ReadonlySet<string>] => [name, new Set([provider])]),
]);

/**
 * #2554 — prefixes of the tool names the kernel builds at runtime: helper
 * tools (`ask_`) and MCP tools (`mcp__`). No bundled module provides one, so
 * no plugin may register a name of this shape.
 */
export const RESERVED_KERNEL_TOOL_NAME_PREFIXES: readonly string[] = ['ask_', 'mcp__'];

export function isReservedKernelToolName(name: string): boolean {
  return (
    RESERVED_KERNEL_TOOL_NAMES.has(name) ||
    // a name that is not a string is the registry's to refuse, not a crash here
    (typeof name === 'string' && RESERVED_KERNEL_TOOL_NAME_PREFIXES.some((prefix) => name.startsWith(prefix)))
  );
}

export type ToolRegistrationMethod = 'register' | 'registerHandler';

/** Thrown when a plugin registers a kernel tool name; fails its activation like a duplicate name. */
export class ReservedKernelToolNameError extends Error {
  constructor(pluginId: string, toolName: string, method: ToolRegistrationMethod) {
    super(
      `ctx.tools.${method}('${toolName}'): plugin '${pluginId}' may not register this tool name — the name is reserved, and only the bundled module that provides it may register it`,
    );
    this.name = 'ReservedKernelToolNameError';
  }
}

/**
 * Refuse a kernel tool name unless the plugin is a bundled module that
 * provides that tool by design. `bundled` comes from the catalogue entry's
 * origin, never from the plugin.
 */
export function assertMayRegisterToolName(
  pluginId: string,
  toolName: string,
  bundled: boolean,
  method: ToolRegistrationMethod,
): void {
  if (!isReservedKernelToolName(toolName)) return;
  if (bundled && BUNDLED_KERNEL_TOOL_PROVIDERS.get(toolName)?.has(pluginId) === true) return;
  throw new ReservedKernelToolNameError(pluginId, toolName, method);
}
