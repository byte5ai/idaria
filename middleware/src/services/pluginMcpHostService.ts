/**
 * The kernel's `mcp` host service behind a plugin's `ctx.mcp` (epic #459 W5,
 * issue #458). `createPluginMcpAccessor` (`platform/pluginContext.ts`) checks
 * the plugin's grant and hands this service a config; the service connects
 * with the config it builds itself from the stored row (`pluginMcpConfig`,
 * #2531/#2543): placeholders filled, stdio argv per argument, nothing of the
 * plugin's own but the server id. A missing or disabled server is refused.
 */

import type {
  McpServerConfig,
  McpServerRow,
  McpToolDescriptor,
  PluginMcpGrantRow,
} from '@idaria/orchestrator';

import { pluginMcpConfig } from '../agents/subAgentToolHydration.js';

export interface PluginMcpHostManager {
  listTools(cfg: McpServerConfig): Promise<readonly McpToolDescriptor[]>;
  callTool(cfg: McpServerConfig, toolName: string, args: Record<string, unknown>): Promise<string>;
}

export interface PluginMcpHostStore {
  listMcpServers(): Promise<readonly McpServerRow[]>;
  listGrantedServerIdsForPlugin(pluginId: string): Promise<readonly string[]>;
  getPluginMcpGrant(pluginId: string, mcpServerId: string): Promise<PluginMcpGrantRow | null>;
}

export interface PluginMcpHostService {
  listTools(cfg: McpServerConfig): Promise<readonly McpToolDescriptor[]>;
  callTool(cfg: McpServerConfig, toolName: string, args: Record<string, unknown>): Promise<string>;
  listServers(): Promise<readonly McpServerRow[]>;
  listGrantedServerIds(pluginId: string): Promise<readonly string[]>;
  /** ADR-0418 — the grant's tool list, `null` for a server-wide grant or none. */
  grantedToolsFor(pluginId: string, serverId: string): Promise<readonly string[] | null>;
}

/** `store` undefined: no server registry on this boot, every call is refused. */
export function createPluginMcpHostService(
  manager: PluginMcpHostManager,
  store: PluginMcpHostStore | undefined,
): PluginMcpHostService {
  const stored = async (cfg: McpServerConfig): Promise<McpServerConfig> => {
    const config = pluginMcpConfig(cfg.id, store ? await store.listMcpServers() : []);
    if (!config) throw new Error(`MCP server "${cfg.id}" is not available (missing or disabled)`);
    return config;
  };
  return {
    listTools: async (cfg) => manager.listTools(await stored(cfg)),
    callTool: async (cfg, toolName, args) => manager.callTool(await stored(cfg), toolName, args),
    listServers: async () => (store ? store.listMcpServers() : []),
    listGrantedServerIds: async (pluginId) => (store ? store.listGrantedServerIdsForPlugin(pluginId) : []),
    grantedToolsFor: async (pluginId, serverId) =>
      store ? ((await store.getPluginMcpGrant(pluginId, serverId))?.tools ?? null) : null,
  };
}
