// ADR-0418 — the `mcp_dependencies:` block of a plugin manifest.
//
//   mcp_dependencies:
//     - catalog_id: pleo
//       tools: [pleo_search_company_expenses, pleo_get_employees]
//
// Read strictly, like `agent_templates:`: the block bounds what the operator
// may grant the plugin on a server, so a block the kernel cannot read in full
// rejects the manifest instead of being completed from defaults. It needs
// `permissions.mcp` — without it the plugin gets no `ctx.mcp` at all.

import type { PluginMcpDependency } from '../api/admin-v1.js';

/** Catalog ids: what the Hub's catalog and `catalog_id` settings use. */
export const MCP_CATALOG_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** MCP tool names as the kernel's grant paths accept them. */
export const MCP_TOOL_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.:/-]{0,127}$/;

const MAX_DEPENDENCIES = 16;
const MAX_TOOLS_PER_DEPENDENCY = 128;

export type McpDependenciesRead =
  | { readonly dependencies: readonly PluginMcpDependency[] }
  | { readonly error: string };

export function readMcpDependencies(raw: unknown, mcpDeclared: boolean): McpDependenciesRead {
  if (raw === undefined || raw === null) return { dependencies: [] };
  if (!Array.isArray(raw)) return { error: '`mcp_dependencies` must be a list' };
  if (raw.length === 0) return { dependencies: [] };
  if (!mcpDeclared) {
    return { error: '`mcp_dependencies` needs `permissions.mcp`' };
  }
  if (raw.length > MAX_DEPENDENCIES) {
    return { error: `\`mcp_dependencies\` declares more than ${String(MAX_DEPENDENCIES)} services` };
  }
  const out: PluginMcpDependency[] = [];
  const seen = new Set<string>();
  for (const [index, item] of raw.entries()) {
    const where = `mcp_dependencies[${String(index)}]`;
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { error: `${where} must be a mapping` };
    }
    const rec = item as Record<string, unknown>;
    const unknownKey = Object.keys(rec).find((k) => k !== 'catalog_id' && k !== 'tools');
    if (unknownKey !== undefined) return { error: `${where} has an unknown key "${unknownKey}"` };
    const catalogId = rec['catalog_id'];
    if (typeof catalogId !== 'string' || !MCP_CATALOG_ID_RE.test(catalogId)) {
      return { error: `${where}.catalog_id must be a catalog id (a-z, 0-9, . _ -)` };
    }
    if (seen.has(catalogId)) return { error: `${where}.catalog_id "${catalogId}" is declared twice` };
    seen.add(catalogId);
    const tools = rec['tools'];
    if (!Array.isArray(tools) || tools.length === 0) {
      return { error: `${where}.tools must be a non-empty list` };
    }
    if (tools.length > MAX_TOOLS_PER_DEPENDENCY) {
      return { error: `${where}.tools lists more than ${String(MAX_TOOLS_PER_DEPENDENCY)} tools` };
    }
    const names: string[] = [];
    for (const tool of tools) {
      if (typeof tool !== 'string' || !MCP_TOOL_NAME_RE.test(tool)) {
        return { error: `${where}.tools holds an invalid tool name` };
      }
      if (names.includes(tool)) return { error: `${where}.tools lists "${tool}" twice` };
      names.push(tool);
    }
    out.push({ catalog_id: catalogId, tools: names });
  }
  return { dependencies: out };
}

/**
 * ADR-0418 — `catalog_id` of an `mcp_server` setup field. Shared by both
 * setup projections (catalog and install schema), so they never disagree.
 * An unusable id is dropped with a warning; the field then accepts any
 * connected server, which the kernel still checks on save.
 */
export function readSetupCatalogId(raw: unknown, where: string): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'string' && MCP_CATALOG_ID_RE.test(raw)) return raw;
  console.warn(`[manifest] ${where}: catalog_id of an mcp_server field is not a catalog id — ignored.`);
  return undefined;
}
