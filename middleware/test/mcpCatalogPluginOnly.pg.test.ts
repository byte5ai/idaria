/**
 * ADR-0418 — migration 0141 and the store-level rules on top of it:
 * `plugin_only` / `catalog_id` on servers, the tool list on plugin grants
 * (non-empty CHECK, a server-wide upsert never widens a list), the store gate
 * that refuses agent grants on a reserved server, and the workflow lookup the
 * `plugin_only` switch names in its 409.
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { AgentGraphStore, ConfigValidationError } from '@idaria/orchestrator';

import { listWorkflowsUsingMcpServer } from '../src/conductor/mcpServerUsage.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'mcpCatalogPluginOnly',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATION = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '..',
  'migrations',
  '0141_mcp_catalog_plugin_tool_grants.sql',
);
const SCHEMA = `mcp_plugin_only_${String(process.pid)}`;

describe('migration 0141 — catalog id, plugin_only, plugin tool lists (pg)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let graph: AgentGraphStore;
  let reserved: string;
  let open: string;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    // The pre-0141 shapes of the two tables the migration alters (0001/0012).
    await pool.query(`
      CREATE TABLE mcp_servers (
        id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name       TEXT NOT NULL UNIQUE,
        transport  TEXT NOT NULL,
        endpoint   TEXT,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE TABLE plugin_mcp_grants (
        plugin_id     TEXT NOT NULL,
        mcp_server_id UUID NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE,
        granted_by    TEXT NOT NULL,
        granted_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (plugin_id, mcp_server_id)
      );
      CREATE TABLE conductor_workflows (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        slug TEXT NOT NULL, name TEXT NOT NULL,
        active_version_id UUID, reaped_at TIMESTAMPTZ
      );
      CREATE TABLE conductor_workflow_versions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        workflow_id UUID NOT NULL, graph JSONB NOT NULL
      );
    `);
    const { rows } = await pool.query<{ id: string; name: string }>(
      `INSERT INTO mcp_servers (name, transport, endpoint) VALUES
         ('Pleo', 'http', 'https://mcp.pleo.io/mcp'), ('Other', 'http', 'https://x.example/mcp')
       RETURNING id, name`,
    );
    reserved = rows.find((r) => r.name === 'Pleo')!.id;
    open = rows.find((r) => r.name === 'Other')!.id;
    await pool.query(
      `INSERT INTO plugin_mcp_grants (plugin_id, mcp_server_id, granted_by) VALUES ('@x/legacy', $1, 'op')`,
      [open],
    );
    const sql = await readFile(MIGRATION, 'utf8');
    await pool.query(sql);
    await pool.query(sql); // idempotent: the schema gate applies every file twice
    graph = new AgentGraphStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('keeps existing servers open and existing grants server-wide', async () => {
    const { rows } = await pool.query<{ plugin_only: boolean; catalog_id: string | null }>(
      'SELECT plugin_only, catalog_id FROM mcp_servers WHERE id = $1',
      [open],
    );
    assert.deepEqual(rows[0], { plugin_only: false, catalog_id: null });
    assert.equal((await graph.getPluginMcpGrant('@x/legacy', open))?.tools, null);
  });

  it('refuses an empty tool list', async () => {
    await assert.rejects(
      pool.query(
        `INSERT INTO plugin_mcp_grants (plugin_id, mcp_server_id, granted_by, tools) VALUES ('@x/p', $1, 'op', '{}')`,
        [reserved],
      ),
      /plugin_mcp_grants_tools_not_empty/,
    );
  });

  it('stores a tool list, and a server-wide upsert never widens it', async () => {
    await graph.upsertPluginMcpGrant('@x/p', reserved, 'op', ['read_a', 'read_b']);
    assert.deepEqual((await graph.getPluginMcpGrant('@x/p', reserved))?.tools, ['read_a', 'read_b']);
    await graph.upsertPluginMcpGrant('@x/p', reserved, 'op2', null);
    assert.deepEqual((await graph.getPluginMcpGrant('@x/p', reserved))?.tools, ['read_a', 'read_b']);
    await graph.upsertPluginMcpGrant('@x/p', reserved, 'op3', ['read_a']);
    assert.deepEqual((await graph.getPluginMcpGrant('@x/p', reserved))?.tools, ['read_a']);
  });

  it('the store gate refuses agent grants on a reserved server only', async () => {
    await graph.setMcpServerPluginOnly(reserved, true);
    await assert.rejects(graph.assertServerOpenToAgents(reserved), (err: unknown) =>
      err instanceof ConfigValidationError && err.reason === 'config.mcp_server_plugin_only');
    await graph.assertServerOpenToAgents(open);
    await graph.setMcpServerPluginOnly(reserved, false);
    await graph.assertServerOpenToAgents(reserved);
  });

  it('finds published workflows with an mcp:<server>:* step, not removed or other ones', async () => {
    const add = async (slug: string, steps: unknown[], reaped = false): Promise<void> => {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO conductor_workflows (slug, name, reaped_at) VALUES ($1, $1, ${reaped ? 'now()' : 'NULL'}) RETURNING id`,
        [slug],
      );
      const wf = rows[0]!.id;
      const { rows: v } = await pool.query<{ id: string }>(
        'INSERT INTO conductor_workflow_versions (workflow_id, graph) VALUES ($1, $2) RETURNING id',
        [wf, JSON.stringify({ steps })],
      );
      await pool.query('UPDATE conductor_workflows SET active_version_id = $2 WHERE id = $1', [wf, v[0]!.id]);
    };
    await add('uses', [{ id: 's1', kind: 'action', actionId: `mcp:${reserved}:read_a` }]);
    await add('other-server', [{ id: 's1', kind: 'action', actionId: `mcp:${open}:read_a` }]);
    await add('removed', [{ id: 's1', kind: 'action', actionId: `mcp:${reserved}:read_a` }], true);
    await add('agent-only', [{ id: 's1', kind: 'agent', agentId: 'belegbert' }]);
    assert.deepEqual(await listWorkflowsUsingMcpServer(pool, reserved), [{ slug: 'uses', name: 'uses' }]);
    assert.deepEqual(await listWorkflowsUsingMcpServer(pool, 'not-a-uuid'), []);
  });
});
