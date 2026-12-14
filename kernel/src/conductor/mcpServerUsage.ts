// ADR-0418 — which workflows would lose a step when an MCP server is reserved
// for plugins. A workflow counts when its ACTIVE (published) version has an
// action step `mcp:<serverId>:<tool>`, enabled or not: a disabled workflow
// that is switched on later would fail at that step. Removed (reaped)
// workflows do not count.

import type { Pool } from 'pg';

import { MCP_ACTION_PREFIX } from './mcpActionId.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function listWorkflowsUsingMcpServer(
  pool: Pick<Pool, 'query'>,
  serverId: string,
): Promise<readonly { slug: string; name: string }[]> {
  // A uuid carries no LIKE wildcard; anything else is refused before SQL.
  if (!UUID_RE.test(serverId)) return [];
  const { rows } = await pool.query<{ slug: string; name: string }>(
    `SELECT w.slug, w.name
       FROM conductor_workflows w
       JOIN conductor_workflow_versions v ON v.id = w.active_version_id
      WHERE w.reaped_at IS NULL
        AND jsonb_typeof(v.graph->'steps') = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(v.graph->'steps') AS step
           WHERE step->>'kind' = 'action'
             AND step->>'actionId' LIKE $1
        )
      ORDER BY w.slug`,
    [`${MCP_ACTION_PREFIX}${serverId.toLowerCase()}:%`],
  );
  return rows;
}
