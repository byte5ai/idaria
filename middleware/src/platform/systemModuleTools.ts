/**
 * ADR 0413 — a system module brings no model-facing tools.
 *
 * A tool reaches an agent only through a grant of its owning plugin
 * (`Orchestrator.isToolGranted`, ADR 0366), and only capability plugins can be
 * granted (`not_a_capability_plugin`, #2054). A tool a system module registers
 * through `ctx.tools.register` is therefore offered to no base-only agent and to
 * no agent with a grant set, except one that still carries a grant row for the
 * module from before #2054 (idaria#2510). Its model-facing surface belongs in a
 * capability plugin that an operator grants per agent, as `@idaria/canvas-publish`
 * does for the canvas helper.
 *
 * The kernel does not refuse the registration: published system modules
 * (`@idaria/ui-orchestrator` up to 0.6.x) register their tools during activation
 * and call them through `ctx.tools.invoke` as their own tools, so a refusal would
 * fail their activation. It names the registration once per plugin and tool, so the
 * drift shows in the log instead of as a canvas that stays empty.
 */

import { effectiveKind, type PluginKind } from '../api/admin-v1.js';

/**
 * The notice for a model-facing tool registration by `pluginId`, or `undefined`
 * when the plugin is not a system module. `kind` is the kind of the INSTALLED
 * plugin's catalogue entry, never a value the plugin states.
 */
export function systemModuleToolNotice(
  kind: PluginKind | undefined,
  pluginId: string,
  toolName: string,
): string | undefined {
  if (kind === undefined || effectiveKind(kind) !== 'system-module') return undefined;
  return (
    `[plugins] system module '${pluginId}' registered the model-facing tool '${toolName}': ` +
    'no agent can be granted it, because only capability plugins can be granted (ADR 0413). ' +
    'Ship the tool in a capability plugin that operators grant per agent.'
  );
}

/** Logs each (plugin, tool) notice once per process. */
export function createSystemModuleToolWarner(
  warn: (line: string) => void,
): (kind: PluginKind | undefined, pluginId: string, toolName: string) => void {
  const seen = new Set<string>();
  return (kind, pluginId, toolName) => {
    const notice = systemModuleToolNotice(kind, pluginId, toolName);
    if (notice === undefined) return;
    const key = `${pluginId}\u0000${toolName}`;
    if (seen.has(key)) return;
    seen.add(key);
    warn(notice);
  };
}

/** The process-wide warner `ctx.tools.register` uses. */
export const warnSystemModuleTool = createSystemModuleToolWarner((line) => console.warn(line));
