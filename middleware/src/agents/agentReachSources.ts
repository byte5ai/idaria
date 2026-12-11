import { mcpToolNameFromRef, type AgentGraphStore } from '@idaria/orchestrator';

import type { InstalledRegistry } from '../plugins/installedRegistry.js';
import type { PluginCatalog } from '../plugins/manifestLoader.js';
import { isCapabilityPlugin } from '../plugins/capabilityPlugins.js';
import {
  computeAgentReach,
  declaredSideEffects,
  discoveredMcpTools,
  type AgentReach,
  type ReachEnvironment,
  type ReachGrants,
  type ReachOptions,
} from './agentReach.js';

/**
 * #2054 — loads what `computeAgentReach` decides on: the connected systems of
 * the instance and one agent's grants. Every source is optional, like the
 * administrator router's getters: without the catalog or installed registry there
 * are no plugin systems, without the agent graph store no MCP systems — the
 * reach then shows what can be known, never a guess.
 */
export interface ReachSources {
  readonly catalog?: Pick<PluginCatalog, 'get'> | undefined;
  readonly installed?: Pick<InstalledRegistry, 'list'> | undefined;
  readonly graph?:
    | Pick<
        AgentGraphStore,
        'listMcpServers' | 'listToolGrantsForAgent' | 'listPluginMcpGrantsForPlugins'
      >
    | undefined;
  /**
   * ADR-0384 — the slugs of the agent's leads that are available to
   * everyone. With it, a grant to a team member of such a lead asks for the
   * confirmation too: through the lead, everyone gets what the member holds.
   * Absent: the agent's teams cannot be read, and nothing is asked for them.
   */
  readonly leadsForEveryone?: ((agentId: string) => Promise<readonly string[]>) | undefined;
}

/** One `agent_plugins` row, as far as reach needs it. */
export interface ReachPluginRow {
  readonly pluginId: string;
  readonly enabled: boolean;
}

export async function loadReachEnvironment(sources: ReachSources): Promise<ReachEnvironment> {
  const { catalog, installed, graph } = sources;
  const plugins =
    catalog && installed
      ? installed.list().flatMap((entry) => {
          const catalogEntry = catalog.get(entry.id);
          if (!catalogEntry || !isCapabilityPlugin(catalogEntry.plugin)) return [];
          return [
            {
              id: entry.id,
              name: catalogEntry.plugin.name,
              sideEffects: declaredSideEffects(catalogEntry.manifest),
            },
          ];
        })
      : [];
  const servers = graph ? await graph.listMcpServers() : [];
  return {
    plugins,
    mcpServers: servers
      .filter((s) => s.status === 'enabled')
      .map((s) => ({ id: s.id, name: s.name, tools: discoveredMcpTools(s.discoveredTools) })),
  };
}

/**
 * `agentId` `undefined`: an agent that does not exist yet (the first-run
 * flow's create path) — it has no tool grants of its own, only the plugin
 * rows it is about to get.
 */
export async function loadReachGrants(
  sources: ReachSources,
  env: ReachEnvironment,
  agentId: string | undefined,
  pluginRows: readonly ReachPluginRow[],
): Promise<ReachGrants> {
  const plugins = pluginRows.map((p) => ({ pluginId: p.pluginId, enabled: p.enabled }));
  const graph = sources.graph;
  if (!graph) return { plugins, mcpToolGrants: [], pluginMcpGrants: [] };
  const serverNames = new Map(env.mcpServers.map((s) => [s.id, s.name]));
  const [toolGrants, pluginMcpGrants] = await Promise.all([
    agentId === undefined ? Promise.resolve([]) : graph.listToolGrantsForAgent(agentId),
    graph.listPluginMcpGrantsForPlugins(plugins.map((p) => p.pluginId)),
  ]);
  return {
    plugins,
    mcpToolGrants: toolGrants.flatMap((g) => {
      if (g.toolKind !== 'mcp' || !g.mcpServerId) return [];
      const serverName = serverNames.get(g.mcpServerId);
      if (serverName === undefined) return [];
      return [{ mcpServerId: g.mcpServerId, toolName: mcpToolNameFromRef(g.toolRef, serverName) }];
    }),
    pluginMcpGrants: pluginMcpGrants.map((g) => ({
      pluginId: g.pluginId,
      mcpServerId: g.mcpServerId,
    })),
  };
}

/** The reach of one agent with the given plugin rows (current or proposed). */
export async function loadAgentReach(
  sources: ReachSources,
  env: ReachEnvironment,
  agentId: string,
  pluginRows: readonly ReachPluginRow[],
  options: ReachOptions = {},
): Promise<AgentReach> {
  return computeAgentReach(env, await loadReachGrants(sources, env, agentId, pluginRows), options);
}

/** The reach as the administrator API answers it. */
export interface ReachDto {
  systems: Array<{
    key: string;
    type: 'plugin' | 'mcp_server';
    ref: string;
    name: string;
    read: boolean;
    write: boolean;
    declared: boolean;
    via: string[];
  }>;
  connected_systems: number;
  covers_every_system: boolean;
  broad: boolean;
  /** ADR-0366 — granted kernel capabilities, next to the systems. */
  kernel_capabilities: Array<{ id: string; name: string; tools: string[] }>;
  /** ADR-0366 — the tools every agent holds without a grant. */
  base_modules: string[];
  /** ADR-0366 — the agent is the instance default: base modules only, `systems` empty. */
  instance_default: boolean;
  /** ADR-0366 — grants the instance default has stored but does not use. */
  inactive_grants: Array<{
    key: string;
    type: 'plugin' | 'kernel_capability' | 'mcp_tool';
    ref: string;
    name: string;
    tool?: string;
  }>;
}

export function reachDto(reach: AgentReach): ReachDto {
  return {
    systems: reach.systems.map((s) => ({
      key: s.key,
      type: s.type,
      ref: s.ref,
      name: s.name,
      read: s.read,
      write: s.write,
      declared: s.declared,
      via: [...s.via],
    })),
    connected_systems: reach.connectedSystems,
    covers_every_system: reach.coversEverySystem,
    broad: reach.broad,
    kernel_capabilities: reach.kernelCapabilities.map((c) => ({ id: c.id, name: c.name, tools: [...c.tools] })),
    base_modules: [...reach.baseModules],
    instance_default: reach.instanceDefault,
    inactive_grants: reach.inactiveGrants.map((g) => ({
      key: g.key,
      type: g.type,
      ref: g.ref,
      name: g.name,
      ...(g.tool !== undefined ? { tool: g.tool } : {}),
    })),
  };
}
