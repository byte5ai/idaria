/**
 * Migration 0153 (ADR 0462) against a real Postgres, with rows that exist
 * before it runs: the objects named after sub-agents become `agent_helpers`
 * objects and the stored values follow.
 *
 *   - table `agent_subagents`, column `agent_tool_grants.subagent_id`, their
 *     constraints, indexes and the notify trigger are renamed, rows kept;
 *   - `notify_agents_changed()` names the new table, so a helper change still
 *     notifies its agent and not 'platform';
 *   - `mcp_call_log.caller_kind`, `tasks.kind` and the privacy pseudo-tool are
 *     moved, and the CHECK admits the new value only;
 *   - `AgentGraphStore` works on the result: the unique-violation name and the
 *     ON CONFLICT target it spells are the renamed ones;
 *   - applied twice, like schema CI does.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { AgentGraphStore, ConfigValidationError } from '@idaria/orchestrator';

import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'helperRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATION = '0153_agent_helpers.sql';
const SCHEMA = `helper_rename_${String(process.pid)}`;

describe('migration 0153 — agent_helpers', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let agentId: string;
  let helperId: string;

  async function names(sql: string): Promise<string[]> {
    const res = await pool.query<{ name: string }>(sql, [SCHEMA]);
    return res.rows.map((r) => r.name).sort();
  }

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });

    // The world before 0153: every earlier core migration, then rows.
    const earlier = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < MIGRATION).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(MIGRATIONS, f), 'utf8'));

    agentId = (
      await pool.query<{ id: string }>(`INSERT INTO agents (slug, name) VALUES ('helper-rename', 'Helper Rename') RETURNING id`)
    ).rows[0]!.id;
    helperId = (
      await pool.query<{ id: string }>(
        `INSERT INTO agent_subagents (parent_agent_id, name) VALUES ($1, 'Research') RETURNING id`,
        [agentId],
      )
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO agent_tool_grants (subagent_id, tool_kind, tool_ref) VALUES ($1, 'native', 'web_search')`,
      [helperId],
    );
    await pool.query(
      `INSERT INTO mcp_call_log (server_name, tool_name, caller_kind, ok, duration_ms)
       VALUES ('srv', 'echo', 'subagent', true, 1), ('srv', 'echo', 'agent', true, 1)`,
    );
    await pool.query(
      `INSERT INTO tasks (kind, input) VALUES ('subagent.hr', '{}'), ('subagent.a.b', '{}'), ('fix_issue', '{}')`,
    );
    await pool.query(
      `INSERT INTO privacy_field_candidates (tool_name, scope, field_path, value_shape)
       VALUES ('sub-agent', '-', 'only_old', 'text'),
              ('sub-agent', '-', 'both', 'text'),
              ('helper', '-', 'both', 'text'),
              ('odoo_execute', 'hr.employee', 'name', 'text')`,
    );

    const migration = await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('renames table and column and keeps the rows', async () => {
    const tables = await names(`SELECT tablename AS name FROM pg_tables WHERE schemaname = $1 AND tablename LIKE 'agent_%s'`);
    assert.ok(tables.includes('agent_helpers'));
    assert.ok(!tables.includes('agent_subagents'));
    const helper = await pool.query(`SELECT name FROM agent_helpers WHERE id = $1`, [helperId]);
    assert.equal(helper.rows[0]?.name, 'Research');
    const grant = await pool.query(`SELECT tool_ref FROM agent_tool_grants WHERE helper_id = $1`, [helperId]);
    assert.equal(grant.rows[0]?.tool_ref, 'web_search');
  });

  it('leaves no constraint, index or trigger of the two tables under the old name', async () => {
    const constraints = await names(
      `SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname IN ('agent_helpers', 'agent_tool_grants')`,
    );
    const indexes = await names(
      `SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename IN ('agent_helpers', 'agent_tool_grants')`,
    );
    const triggers = await names(
      `SELECT tg.tgname AS name FROM pg_trigger tg JOIN pg_class t ON t.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'agent_helpers' AND NOT tg.tgisinternal`,
    );
    for (const name of [...constraints, ...indexes, ...triggers]) assert.doesNotMatch(name, /subagent/);
    for (const expected of [
      'agent_helpers_pkey',
      'agent_helpers_parent_agent_id_name_key',
      'agent_helpers_parent_agent_id_fkey',
      'agent_helpers_skill_id_fkey',
      'agent_tool_grants_helper_id_fkey',
    ]) {
      assert.ok(constraints.includes(expected), `${expected} missing: ${constraints.join(', ')}`);
    }
    for (const expected of [
      'agent_helpers_parent_idx',
      'agent_helpers_skill_idx',
      'agent_tool_grants_helper_idx',
      'agent_tool_grants_helper_uidx',
    ]) {
      assert.ok(indexes.includes(expected), `${expected} missing: ${indexes.join(', ')}`);
    }
    assert.deepEqual(triggers, ['agent_helpers_notify']);
  });

  it('a helper change notifies its agent, not the platform', async () => {
    const client = await pool.connect();
    try {
      const payloads: string[] = [];
      client.on('notification', (msg) => {
        if (msg.channel === 'agents_changed' && msg.payload) payloads.push(msg.payload);
      });
      await client.query('LISTEN agents_changed');
      await client.query(`UPDATE agent_helpers SET max_tokens = 1000 WHERE id = $1`, [helperId]);
      await client.query('SELECT 1');
      await new Promise((r) => setTimeout(r, 200));
      await client.query('UNLISTEN agents_changed');
      assert.ok(payloads.includes(agentId), `expected the agent id, got ${JSON.stringify(payloads)}`);
    } finally {
      client.release();
    }
  });

  it('moves the stored values and narrows the CHECK to the new one', async () => {
    const kinds = await pool.query<{ caller_kind: string }>(`SELECT caller_kind FROM mcp_call_log ORDER BY caller_kind`);
    assert.deepEqual(kinds.rows.map((r) => r.caller_kind), ['agent', 'helper']);
    await assert.rejects(
      pool.query(`INSERT INTO mcp_call_log (server_name, tool_name, caller_kind, ok, duration_ms) VALUES ('s', 't', 'subagent', true, 1)`),
      /mcp_call_log_caller_kind_chk/,
    );
    await pool.query(`INSERT INTO mcp_call_log (server_name, tool_name, caller_kind, ok, duration_ms) VALUES ('s', 't', 'helper', true, 1)`);

    const tasks = await pool.query<{ kind: string }>(`SELECT kind FROM tasks ORDER BY kind`);
    assert.deepEqual(tasks.rows.map((r) => r.kind), ['fix_issue', 'helper.a.b', 'helper.hr']);

    const fields = await pool.query<{ tool_name: string; field_path: string }>(
      `SELECT tool_name, field_path FROM privacy_field_candidates ORDER BY tool_name, field_path`,
    );
    assert.deepEqual(
      fields.rows.map((r) => `${r.tool_name}:${r.field_path}`),
      ['helper:both', 'helper:only_old', 'odoo_execute:name'],
    );
  });

  it('AgentGraphStore reads and writes the renamed schema', async () => {
    const store = new AgentGraphStore(pool);
    const helpers = await store.listAllHelpers();
    assert.deepEqual(helpers.map((h) => h.name), ['Research']);

    // The unique violation is mapped by constraint name.
    await assert.rejects(
      store.createHelper({ parentAgentId: agentId, name: 'Research' }),
      (err: unknown) => err instanceof ConfigValidationError && /already exists/.test(err.message),
    );

    // The helper grant is idempotent through the renamed partial unique index.
    const first = await store.createToolGrant({ helperId, toolKind: 'native', toolRef: 'web_search' });
    const second = await store.createToolGrant({ helperId, toolKind: 'native', toolRef: 'web_search' });
    assert.equal(first.id, second.id);
    const count = await pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM agent_tool_grants WHERE helper_id = $1`,
      [helperId],
    );
    assert.equal(count.rows[0]?.count, '1');
  });
});
