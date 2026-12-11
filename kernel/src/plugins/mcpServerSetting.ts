// ADR-0418 — a plugin setting of type `mcp_server`.
//
// The value is the id of a connected MCP server. Shape is checked by
// `coerceSetupFieldValue` (a uuid string); this module adds the check that
// needs the server registry: the server exists, and when the field names a
// `catalog_id`, the server was created from that catalog entry. Fail closed:
// without a server registry no value is accepted. The setting grants nothing —
// the plugin reaches the server only through an administrator's plugin MCP grant.

import type { InstallSetupField } from '../api/admin-v1.js';

export interface McpServerSettingSource {
  listMcpServers(): Promise<
    readonly { readonly id: string; readonly catalogId?: string | null }[]
  >;
}

export interface McpServerSettingRefusal {
  readonly code: 'mcp_server_unavailable' | 'mcp_server_not_found' | 'mcp_server_catalog_mismatch';
  readonly message: string;
  readonly params?: Record<string, string>;
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function checkMcpServerSetting(
  field: Pick<InstallSetupField, 'key' | 'catalog_id'>,
  value: string,
  source: McpServerSettingSource | undefined,
): Promise<McpServerSettingRefusal | null> {
  if (!source) {
    return {
      code: 'mcp_server_unavailable',
      message: `"${field.key}": no MCP server registry on this instance`,
    };
  }
  const server = (await source.listMcpServers()).find((s) => s.id === value);
  if (!server) {
    return { code: 'mcp_server_not_found', message: `"${field.key}": no connected MCP server with this id` };
  }
  if (field.catalog_id !== undefined && server.catalogId !== field.catalog_id) {
    return {
      code: 'mcp_server_catalog_mismatch',
      message: `"${field.key}": the server was not connected from catalog entry "${field.catalog_id}"`,
      params: { catalogId: field.catalog_id },
    };
  }
  return null;
}
