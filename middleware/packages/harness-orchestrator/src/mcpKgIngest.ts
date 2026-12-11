/**
 * Epic #459 — LIVE per-MCP-server Knowledge-Graph ingestion set.
 *
 * Mirrors mcpPrivacyBypass: the ingestion decision is read at dispatch time by
 * server id (a `registry.reload()` is additive and won't update a baked flag),
 * refreshed by the middleware whenever an MCP server changes.
 */

import { consumerHandles } from './bootHandles.js';
import type { McpServerSetSetter } from './mcpPrivacyBypass.js';

let ingestServerIds: ReadonlySet<string> = new Set();

/**
 * #2716 / ADR 0442 — replaces the set of MCP server ids whose successful tool
 * results are written to the Knowledge Graph. A boot handle: the kernel's MCP
 * grant policy takes `grantPolicy` when its module loads and calls it on boot
 * and on each change; `kernel` is the kernel's boot slot. Not in the package
 * index.
 */
export const installMcpKgIngestServers = consumerHandles<
  'grantPolicy' | 'kernel',
  McpServerSetSetter
>('MCP knowledge graph ingest', ['grantPolicy', 'kernel'], (ids) => {
  ingestServerIds = new Set(ids);
});

/** True when this MCP server is currently administrator-flagged for KG ingestion. */
export function isMcpServerKgIngest(serverId: string | undefined): boolean {
  return serverId !== undefined && ingestServerIds.has(serverId);
}
