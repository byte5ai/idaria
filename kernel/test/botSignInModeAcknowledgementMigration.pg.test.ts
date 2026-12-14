/**
 * Migration 0158 against a real Postgres, with rows that exist before it
 * runs: the objects named after channel identities, MCP delegation and "acks"
 * take the product words, and nothing stored changes its meaning.
 *
 *   - `agent_channel_identities` becomes `agent_bots` with its constraints
 *     and its notify trigger; the bot row survives;
 *   - `mcp_servers.delegation` becomes `sign_in_mode`, its CHECK follows, and
 *     every server keeps exactly the mode it had (`per_user` stays `per_user`,
 *     `service` stays `service`: the confused-deputy line of migration 0031);
 *   - the two acknowledgement tables and the three `plugin_verdicts` columns
 *     are renamed and every acknowledgement survives (a lost one would block
 *     the tool again, ADR 0061);
 *   - the stores work on the result: the unique-violation names
 *     `agentBotStore` spells and the columns `AgentGraphStore` reads;
 *   - applied twice, and once more after 0105 was re-applied, like schema CI.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { AgentGraphStore, ConfigStore } from '@idaria/orchestrator';

import { AgentBotConflict, createAgentBotStore } from '../src/platform/agentBotStore.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'botSignInModeAcknowledgementMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const MIGRATION = '0158_bot_sign_in_mode_acknowledgement.sql';
const SCHEMA = `bot_signin_ack_${String(process.pid)}`;
const VERIFIER = 'v-test';

describe('migration 0158 — agent_bots, sign_in_mode, acknowledgements', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let agentId: string;
  let otherAgentId: string;
  let sharedServerId: string;
  let perUserServerId: string;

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

    // The world before 0158: every earlier core migration, then rows.
    const earlier = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < MIGRATION).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(MIGRATIONS, f), 'utf8'));

    const agent = async (slug: string): Promise<string> =>
      (await pool.query<{ id: string }>(`INSERT INTO agents (slug, name) VALUES ($1, $1) RETURNING id`, [slug])).rows[0]!.id;
    agentId = await agent('bot-rename');
    otherAgentId = await agent('bot-rename-other');
    await pool.query(
      `INSERT INTO agent_channel_identities (agent_id, channel_type, channel_key, display_name)
       VALUES ($1, 'telegram', 'bot-4711', 'Mira')`,
      [agentId],
    );

    const server = async (name: string, mode: string): Promise<string> =>
      (
        await pool.query<{ id: string }>(
          `INSERT INTO mcp_servers (name, transport, endpoint, delegation) VALUES ($1, 'http', 'https://mcp.example', $2) RETURNING id`,
          [name, mode],
        )
      ).rows[0]!.id;
    sharedServerId = await server('shared', 'service');
    perUserServerId = await server('personal', 'per_user');

    await pool.query(
      `INSERT INTO skill_verdict_acks (content_hash, verifier_version, acked_by, acked_at)
       VALUES ('hash-skill', $1, 'ada@example.com', '2026-01-02T03:04:05Z')`,
      [VERIFIER],
    );
    await pool.query(
      `INSERT INTO mcp_tool_verdict_acks (server_id, tool_name, verifier_version, content_hash, acked_by, acked_at)
       VALUES ($1, 'delete_everything', $2, 'hash-tool', 'ada@example.com', '2026-01-02T03:04:05Z')`,
      [sharedServerId, VERIFIER],
    );
    await pool.query(
      `INSERT INTO plugin_verdicts (content_hash, verifier_version, plugin_id, severity, ack_by, ack_at, ack_severity)
       VALUES ('hash-plugin', $1, '@acme/tool', 'high_risk', 'ada@example.com', '2026-01-02T03:04:05Z', 'high_risk')`,
      [VERIFIER],
    );

    const migration = await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
    // Schema CI re-applies every file that names no renamed column. 0105 is
    // one of them and re-creates the old bot table, empty.
    await pool.query(await readFile(resolve(MIGRATIONS, '0105_agent_channel_identities.sql'), 'utf8'));
    await pool.query(migration);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('leaves no table, column, constraint, index or trigger under an old name', async () => {
    const tables = await names(`SELECT tablename AS name FROM pg_tables WHERE schemaname = $1`);
    for (const gone of ['agent_channel_identities', 'skill_verdict_acks', 'mcp_tool_verdict_acks']) {
      assert.ok(!tables.includes(gone), `${gone} is still there`);
    }
    for (const there of ['agent_bots', 'skill_verdict_acknowledgements', 'mcp_tool_verdict_acknowledgements']) {
      assert.ok(tables.includes(there), `${there} is missing`);
    }

    const columns = await names(
      `SELECT table_name || '.' || column_name AS name FROM information_schema.columns
        WHERE table_schema = $1
          AND table_name IN ('mcp_servers', 'plugin_verdicts', 'skill_verdict_acknowledgements', 'mcp_tool_verdict_acknowledgements')`,
    );
    for (const gone of ['delegation', 'acked_by', 'acked_at', 'ack_by', 'ack_at', 'ack_severity']) {
      assert.ok(!columns.some((c) => c.endsWith(`.${gone}`)), `column ${gone} is still there`);
    }
    for (const there of [
      'mcp_servers.sign_in_mode',
      'plugin_verdicts.acknowledged_by',
      'plugin_verdicts.acknowledged_at',
      'plugin_verdicts.acknowledged_severity',
      'skill_verdict_acknowledgements.acknowledged_by',
      'skill_verdict_acknowledgements.acknowledged_at',
      'mcp_tool_verdict_acknowledgements.acknowledged_by',
      'mcp_tool_verdict_acknowledgements.acknowledged_at',
    ]) {
      assert.ok(columns.includes(there), `${there} is missing: ${columns.join(', ')}`);
    }

    const renamed = `('agent_bots', 'skill_verdict_acknowledgements', 'mcp_tool_verdict_acknowledgements', 'mcp_servers')`;
    const constraints = await names(
      `SELECT c.conname AS name FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname IN ${renamed}`,
    );
    const indexes = await names(`SELECT indexname AS name FROM pg_indexes WHERE schemaname = $1 AND tablename IN ${renamed}`);
    const triggers = await names(
      `SELECT tg.tgname AS name FROM pg_trigger tg JOIN pg_class t ON t.oid = tg.tgrelid JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND t.relname = 'agent_bots' AND NOT tg.tgisinternal`,
    );
    for (const name of [...constraints, ...indexes, ...triggers]) {
      assert.doesNotMatch(name, /channel_identit|delegation|_acks/);
    }
    for (const expected of [
      'agent_bots_pkey',
      'agent_bots_key_unique',
      'agent_bots_type_check',
      'agent_bots_key_check',
      'agent_bots_agent_id_fkey',
      'mcp_servers_sign_in_mode_chk',
      'skill_verdict_acknowledgements_pkey',
      'mcp_tool_verdict_acknowledgements_pkey',
      'mcp_tool_verdict_acknowledgements_server_id_fkey',
    ]) {
      assert.ok(constraints.includes(expected), `${expected} missing: ${constraints.join(', ')}`);
    }
    assert.deepEqual(triggers, ['agent_bots_notify']);
  });

  it('keeps the bot, and the stores read and guard it under the new names', async () => {
    const bots = await new ConfigStore(pool).listBots();
    assert.deepEqual(
      bots.filter((b) => b.agentId === agentId).map((b) => [b.channelType, b.channelKey]),
      [['telegram', 'bot-4711']],
    );

    const store = createAgentBotStore(pool);
    assert.equal((await store.get(agentId, 'telegram'))?.displayName, 'Mira');
    // The unique violations are mapped by constraint name.
    await assert.rejects(
      store.insert({ agentId, channelType: 'telegram', channelKey: 'bot-other' }),
      (err: unknown) => err instanceof AgentBotConflict && err.reason === 'agent_has_bot',
    );
    await assert.rejects(
      store.insert({ agentId: otherAgentId, channelType: 'telegram', channelKey: 'bot-4711' }),
      (err: unknown) => err instanceof AgentBotConflict && err.reason === 'bot_taken',
    );
  });

  it('a bot change still notifies the registry', async () => {
    const client = await pool.connect();
    try {
      const payloads: string[] = [];
      client.on('notification', (msg) => {
        if (msg.channel === 'agents_changed' && msg.payload) payloads.push(msg.payload);
      });
      await client.query('LISTEN agents_changed');
      await client.query(`UPDATE agent_bots SET display_name = 'Mira B.' WHERE agent_id = $1`, [agentId]);
      await client.query('SELECT 1');
      await new Promise((r) => setTimeout(r, 200));
      await client.query('UNLISTEN agents_changed');
      assert.ok(payloads.length > 0, 'no agents_changed notification for a bot change');
    } finally {
      client.release();
    }
  });

  it('every server keeps exactly the sign-in mode it had, and the CHECK still holds', async () => {
    const rows = await pool.query<{ name: string; sign_in_mode: string }>(`SELECT name, sign_in_mode FROM mcp_servers ORDER BY name`);
    assert.deepEqual(
      rows.rows.map((r) => [r.name, r.sign_in_mode]),
      [
        ['personal', 'per_user'],
        ['shared', 'service'],
      ],
    );
    await assert.rejects(
      pool.query(`UPDATE mcp_servers SET sign_in_mode = 'both' WHERE id = $1`, [perUserServerId]),
      /mcp_servers_sign_in_mode_chk/,
    );
    // A new server still defaults to the fail-closed mode.
    const fresh = await pool.query<{ sign_in_mode: string }>(
      `INSERT INTO mcp_servers (name, transport, endpoint) VALUES ('fresh', 'http', 'https://mcp.example') RETURNING sign_in_mode`,
    );
    assert.equal(fresh.rows[0]?.sign_in_mode, 'per_user');

    const store = new AgentGraphStore(pool);
    const byName = new Map((await store.listMcpServers()).map((s) => [s.name, s.signInMode]));
    assert.deepEqual([byName.get('personal'), byName.get('shared'), byName.get('fresh')], ['per_user', 'service', 'per_user']);
    const switched = await store.setMcpServerSignInMode(perUserServerId, 'service');
    assert.equal(switched?.signInMode, 'service');
  });

  it('every acknowledgement survives and the store reads and writes the renamed columns', async () => {
    const store = new AgentGraphStore(pool);

    const skill = await store.getSkillVerdictAcknowledgement('hash-skill', VERIFIER);
    assert.equal(skill?.acknowledgedBy, 'ada@example.com');
    assert.equal(skill?.acknowledgedAt.toISOString(), '2026-01-02T03:04:05.000Z');
    const again = await store.upsertSkillVerdictAcknowledgement('hash-skill-2', VERIFIER, 'bob@example.com');
    assert.equal(again.acknowledgedBy, 'bob@example.com');

    const tools = await store.listMcpToolVerdictAcknowledgements(VERIFIER);
    assert.deepEqual(
      tools.map((t) => [t.serverId, t.toolName, t.contentHash, t.acknowledgedBy]),
      [[sharedServerId, 'delete_everything', 'hash-tool', 'ada@example.com']],
    );

    const plugin = await pool.query<{ acknowledged_by: string; acknowledged_at: Date; acknowledged_severity: string }>(
      `SELECT acknowledged_by, acknowledged_at, acknowledged_severity FROM plugin_verdicts WHERE content_hash = 'hash-plugin'`,
    );
    assert.deepEqual(
      [plugin.rows[0]?.acknowledged_by, plugin.rows[0]?.acknowledged_at.toISOString(), plugin.rows[0]?.acknowledged_severity],
      ['ada@example.com', '2026-01-02T03:04:05.000Z', 'high_risk'],
    );
    const repeated = await store.upsertPluginVerdictAcknowledgement('hash-plugin', VERIFIER, 'cy@example.com');
    assert.equal(repeated?.acknowledgedBy, 'cy@example.com');
  });

  it('refuses to drop an old bot table that holds rows next to the new one', async () => {
    await pool.query(await readFile(resolve(MIGRATIONS, '0105_agent_channel_identities.sql'), 'utf8'));
    await pool.query(
      `INSERT INTO agent_channel_identities (agent_id, channel_type, channel_key) VALUES ($1, 'slack', 'stray')`,
      [otherAgentId],
    );
    await assert.rejects(pool.query(await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8')), /holds rows next to agent_bots/);
    await pool.query(`DELETE FROM agent_channel_identities`);
    await pool.query(await readFile(resolve(MIGRATIONS, MIGRATION), 'utf8'));
    assert.equal((await pool.query(`SELECT to_regclass('${SCHEMA}.agent_channel_identities') AS t`)).rows[0]?.t, null);
  });
});
