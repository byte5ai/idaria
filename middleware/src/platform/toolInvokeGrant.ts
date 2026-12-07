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
 *  - a kernel tool whose registry handler serves one agent's own instances
 *    (question cards, calendar, graph, roster): never. It belongs to that
 *    agent's tool loop, and the handler here is not the acting agent's;
 *  - the call runs for an agent (named by a system module, stated by kernel
 *    code, or the agent whose turn it is): that agent's grant and nothing
 *    else, asked with the same `isToolGranted` the model's tool loop uses, so
 *    the instance default's base-only rule (ADR-0366) and a facilitator's
 *    stricter rule hold here too;
 *  - no agent: no kernel tool. Another plugin's tool runs only for a plugin
 *    it is a declared dependency of (`depends_on`). No plugin kind is exempt.
 *
 * Pure: every fact is passed in, so the rule is testable without a kernel.
 */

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
  /** A kernel tool whose registry handler runs on one agent's own instances. */
  readonly boundToAgentInstance: boolean;
}

/**
 * The agent a call runs for.
 *  - `named`: the calling plugin named it (`options.agentId`). `grants` is
 *    `undefined` when the kernel serves no enabled agent with that id.
 *  - `ambient`: the kernel knows it: the agent whose sealed turn the call runs
 *    in, or the agent kernel code acts for.
 *  - `none`: a job, a route, activation, or a scope no orchestrator opened.
 */
export type ToolInvokeAgent =
  | { readonly kind: 'named'; readonly grants: AgentToolGrants | undefined }
  | { readonly kind: 'ambient'; readonly grants: AgentToolGrants }
  | { readonly kind: 'none' };

export interface ToolInvokeRequest {
  readonly callerPluginId: string;
  /** The caller is infrastructure of the instance (`kind: system-module` in
   *  its installed manifest). Decides one thing: whether it may name an agent. */
  readonly callerIsSystemModule: boolean;
  /** The plugins the caller declares it builds on (`depends_on`, transitive). */
  readonly callerDependsOn: ReadonlySet<string>;
  readonly tool: ToolInvokeTarget;
  readonly agent: ToolInvokeAgent;
}

export type ToolInvokeRefusal =
  | 'naming_an_agent_not_allowed'
  | 'named_agent_unavailable'
  | 'agent_not_granted'
  | 'bound_to_the_agents_own_loop'
  | 'kernel_tool_needs_an_agent'
  | 'plugin_not_a_dependency'
  | 'system_module_names_no_agent';

export type ToolInvokeDecision =
  | { readonly allowed: true; readonly via: 'own_tool' | 'agent_grant' | 'declared_dependency' }
  | { readonly allowed: false; readonly reason: ToolInvokeRefusal };

function allow(via: Extract<ToolInvokeDecision, { allowed: true }>['via']): ToolInvokeDecision {
  return { allowed: true, via };
}

function refuse(reason: ToolInvokeRefusal): ToolInvokeDecision {
  return { allowed: false, reason };
}

export function decideToolInvoke(req: ToolInvokeRequest): ToolInvokeDecision {
  const { tool, agent } = req;
  // First, so a plugin that may not name an agent learns it on every call,
  // its own tools included.
  if (agent.kind === 'named' && !req.callerIsSystemModule) return refuse('naming_an_agent_not_allowed');
  if (tool.ownerPluginId !== undefined && tool.ownerPluginId === req.callerPluginId) {
    return allow('own_tool');
  }
  if (tool.boundToAgentInstance) return refuse('bound_to_the_agents_own_loop');
  if (agent.kind === 'named') {
    return agent.grants !== undefined ? decideForAgent(agent.grants, tool) : refuse('named_agent_unavailable');
  }
  if (agent.kind === 'ambient') return decideForAgent(agent.grants, tool);
  // No agent: what a plugin does on its own account.
  if (tool.ownerPluginId === undefined) return refuse('kernel_tool_needs_an_agent');
  if (req.callerDependsOn.has(tool.ownerPluginId)) return allow('declared_dependency');
  // A system module is refused like every other plugin; its refusal says what
  // it has to do instead (name the agent).
  return refuse(req.callerIsSystemModule ? 'system_module_names_no_agent' : 'plugin_not_a_dependency');
}

function decideForAgent(grants: AgentToolGrants, tool: ToolInvokeTarget): ToolInvokeDecision {
  return grants.isToolGranted(tool.name, tool.ownerPluginId, tool.orchestratorScope)
    ? allow('agent_grant')
    : refuse('agent_not_granted');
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
    case 'bound_to_the_agents_own_loop':
      return `${head} — it runs only as the agent's own tool call`;
    case 'kernel_tool_needs_an_agent':
      return `${head} — a kernel tool runs only for an agent that holds it`;
    case 'plugin_not_a_dependency':
      return `${head} — outside an agent's turn a plugin reaches another plugin's tool only when it lists that plugin under depends_on`;
    case 'system_module_names_no_agent':
      return `${head} — name the agent the call runs for (options.agentId, @idaria/plugin-api 1.118.0); a version of this plugin built for it is needed`;
  }
}
