/**
 * ADR-0393 — whose grant covers a plugin's `ctx.tools.invoke` call.
 *
 * `ctx.tools.invoke` runs a handler of the kernel-wide native-tool registry
 * with no model in the seat. The registry holds every plugin's tools and the
 * kernel's own, so without a rule here a plugin reaches tools no agent was
 * granted. The rule, in order:
 *
 *  - naming an agent (`options.agentId`) is a system module's right, like
 *    `agentEnvelope@1`; any other plugin that names one is refused;
 *  - a plugin's own tool: always (it could call its handler directly);
 *  - the call runs for an agent (named by a system module, stated by kernel
 *    code, or the turn's agent): that agent's grant and nothing else, asked
 *    with the same `isToolGranted` the model's tool loop uses, so the
 *    instance default's base-only rule (ADR-0366) and a facilitator's
 *    stricter rule hold here too;
 *  - no agent: a base module runs; a kernel capability runs only when the
 *    plugin's manifest declares it (`permissions.kernel_capabilities`);
 *    another plugin's tool runs only for a plugin it is a declared dependency
 *    of (`depends_on`). There is no exception by plugin kind.
 *
 * Pure: every fact is passed in, so the rule is testable without a kernel.
 */

import {
  BASE_MODULE_TOOL_NAMES,
  kernelCapabilityOfTool,
} from '@idaria/orchestrator';

/** The grant check of one agent, as `Orchestrator.isToolGranted` answers it. */
export interface AgentToolGrants {
  isToolGranted(name: string, pluginId: string | undefined, orchestratorScope?: string): boolean;
}

export interface ToolInvokeTarget {
  readonly name: string;
  /** The plugin that registered the tool; `undefined` for a kernel tool. */
  readonly ownerPluginId: string | undefined;
  /** The one orchestrator a tool belongs to (`NativeToolEntry.orchestratorScope`). */
  readonly orchestratorScope: string | undefined;
}

/**
 * The agent a call runs for.
 *  - `named`: the calling plugin named it (`options.agentId`). `grants` is
 *    `undefined` when the kernel serves no enabled agent with that id.
 *  - `ambient`: the kernel knows it (its turn, or kernel code acting for it).
 *    `grants` is `undefined` when the kernel cannot resolve the agent (no
 *    registry, unknown slug); it then holds the base modules only.
 *  - `none`: a job, a route, activation.
 */
export type ToolInvokeAgent =
  | { readonly kind: 'named'; readonly grants: AgentToolGrants | undefined }
  | { readonly kind: 'ambient'; readonly grants: AgentToolGrants | undefined }
  | { readonly kind: 'none' };

export interface ToolInvokeRequest {
  readonly callerPluginId: string;
  /** The caller is infrastructure of the instance (`kind: system-module` in
   *  its installed manifest). Decides one thing: whether it may name an agent. */
  readonly callerIsSystemModule: boolean;
  /** The plugins the caller declares it builds on (`depends_on`, transitive). */
  readonly callerDependsOn: ReadonlySet<string>;
  /** Kernel capability ids the caller's manifest declares. */
  readonly callerKernelCapabilities: ReadonlySet<string>;
  readonly tool: ToolInvokeTarget;
  readonly agent: ToolInvokeAgent;
}

export type ToolInvokeRefusal =
  | 'naming_an_agent_not_allowed'
  | 'named_agent_unavailable'
  | 'agent_not_granted'
  | 'kernel_capability_not_declared'
  | 'kernel_tool_needs_an_agent'
  | 'plugin_not_a_dependency'
  | 'system_module_names_no_agent';

export type ToolInvokeDecision =
  | { readonly allowed: true; readonly via: 'own_tool' | 'agent_grant' | 'base_module' | 'declared' }
  | { readonly allowed: false; readonly reason: ToolInvokeRefusal };

const ALLOW = (via: Extract<ToolInvokeDecision, { allowed: true }>['via']): ToolInvokeDecision => ({
  allowed: true,
  via,
});
const REFUSE = (reason: ToolInvokeRefusal): ToolInvokeDecision => ({ allowed: false, reason });

export function decideToolInvoke(req: ToolInvokeRequest): ToolInvokeDecision {
  const { tool, agent } = req;
  // First, so a plugin that may not name an agent learns it on every call,
  // its own tools included.
  if (agent.kind === 'named' && !req.callerIsSystemModule) return REFUSE('naming_an_agent_not_allowed');
  if (tool.ownerPluginId !== undefined && tool.ownerPluginId === req.callerPluginId) {
    return ALLOW('own_tool');
  }
  if (agent.kind === 'named') {
    if (agent.grants === undefined) return REFUSE('named_agent_unavailable');
    return agentHolds(agent.grants, tool) ? ALLOW('agent_grant') : REFUSE('agent_not_granted');
  }
  if (agent.kind === 'ambient') {
    const holds = agent.grants !== undefined ? agentHolds(agent.grants, tool) : isBaseModule(tool);
    return holds ? ALLOW('agent_grant') : REFUSE('agent_not_granted');
  }
  if (tool.ownerPluginId === undefined) return decideKernelToolWithoutAgent(req);
  if (req.callerDependsOn.has(tool.ownerPluginId)) return ALLOW('declared');
  // A system module is refused like every other plugin; its refusal says what
  // it has to do instead (name the agent).
  return REFUSE(req.callerIsSystemModule ? 'system_module_names_no_agent' : 'plugin_not_a_dependency');
}

function agentHolds(grants: AgentToolGrants, tool: ToolInvokeTarget): boolean {
  return grants.isToolGranted(tool.name, tool.ownerPluginId, tool.orchestratorScope);
}

/** What an agent the kernel cannot resolve still holds (ADR-0366: no registry, base only). */
function isBaseModule(tool: ToolInvokeTarget): boolean {
  return (
    tool.ownerPluginId === undefined &&
    tool.orchestratorScope === undefined &&
    BASE_MODULE_TOOL_NAMES.has(tool.name)
  );
}

function decideKernelToolWithoutAgent(req: ToolInvokeRequest): ToolInvokeDecision {
  const { tool } = req;
  // A tool an orchestrator registered for itself is that agent's alone.
  if (tool.orchestratorScope !== undefined) return REFUSE('kernel_tool_needs_an_agent');
  if (BASE_MODULE_TOOL_NAMES.has(tool.name)) return ALLOW('base_module');
  const capability = kernelCapabilityOfTool(tool.name);
  // Self-gated and unclassified kernel tools have no declaration to stand on.
  if (capability === undefined) return REFUSE('kernel_tool_needs_an_agent');
  return req.callerKernelCapabilities.has(capability)
    ? ALLOW('declared')
    : REFUSE('kernel_capability_not_declared');
}

/** The refusal as the calling plugin reads it. States the rule, not the tool's reach. */
export function toolInvokeRefusalMessage(
  callerPluginId: string,
  toolName: string,
  reason: ToolInvokeRefusal,
): string {
  const head = `tools.invoke: plugin '${callerPluginId}' may not invoke '${toolName}'`;
  switch (reason) {
    case 'naming_an_agent_not_allowed':
      return `${head} for a named agent — only a system module may name an agent (options.agentId)`;
    case 'named_agent_unavailable':
      return `${head} — the named agent is not available`;
    case 'agent_not_granted':
      return `${head} — the agent this call runs for does not hold it`;
    case 'kernel_capability_not_declared': {
      const capability = kernelCapabilityOfTool(toolName);
      return `${head} — outside an agent's turn it needs '${String(capability)}' under permissions.kernel_capabilities in the manifest`;
    }
    case 'kernel_tool_needs_an_agent':
      return `${head} — it runs only for an agent that holds it`;
    case 'plugin_not_a_dependency':
      return `${head} — outside an agent's turn a plugin reaches another plugin's tool only when it lists that plugin under depends_on`;
    case 'system_module_names_no_agent':
      return `${head} — name the agent the call runs for (options.agentId, @idaria/plugin-api 1.118.0); a version of this plugin built for it is needed`;
  }
}
