/**
 * The migrations of the Privacy Shield / fact check rename against a real
 * Postgres that holds rows of the time before it:
 *
 *   - core `0157_privacy_shield_fact_check.sql` moves the two plugin ids in
 *     bindings and grants, the stored privacy mode value and the fact check's
 *     setup keys, so an agent keeps its shield binding and its settings;
 *   - knowledge-graph `0043_fact_check_tables.sql` renames the fact check's
 *     tables with their indexes and sequences, keeps the rows, moves the usage
 *     label, and `FactCheckStore` writes to the result;
 *   - memory `0002_chat_session_fact_check_keys.sql` moves the summary keys in
 *     stored chat sessions and leaves the receipt key alone;
 *   - each is applied twice, and the knowledge-graph file survives the schema
 *     CI re-apply pass (0012 re-creates the former tables empty).
 *
 * Own schemas (search_path pinned) so parallel pg suites never collide. The
 * former names are spelled here because this file builds the old world.
 */

import { strict as assert } from 'node:assert';
import { readFile, readdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { FactCheckStore } from '@idaria/fact-check';

import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'shieldFactCheckRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = resolve(HERE, '..', 'migrations');
const KG_DIR = resolve(HERE, '..', 'packages', 'harness-knowledge-graph-neon', 'src', 'migrations');
const MEMORY_DIR = resolve(HERE, '..', 'packages', 'harness-memory-postgres', 'src', 'migrations');
const CORE_FILE = '0157_privacy_shield_fact_check.sql';
const KG_FILE = '0043_fact_check_tables.sql';
const MEMORY_FILE = '0002_chat_session_fact_check_keys.sql';

const FORMER_SHIELD = '@idaria/plugin-privacy-guard';
const FORMER_FACT_CHECK = '@idaria/verifier';
const SHIELD = '@idaria/plugin-privacy-shield';
const FACT_CHECK = '@idaria/fact-check';

async function freshSchema(schema: string): Promise<Pool> {
  const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
  await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  await bootstrap.end();
  return new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${schema},public` });
}

describe('core migration 0157 — plugin ids and stored values', { skip: !pgAvailable }, () => {
  const SCHEMA = `shield_rename_core_${String(process.pid)}`;
  let pool: Pool;
  let agentId: string;

  before(async () => {
    pool = await freshSchema(SCHEMA);
    const earlier = (await readdir(CORE_DIR)).filter((f) => f.endsWith('.sql') && f < CORE_FILE).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(CORE_DIR, f), 'utf8'));

    agentId = (
      await pool.query<{ id: string }>(`INSERT INTO agents (slug, name) VALUES ('shield-rename', 'Shield Rename') RETURNING id`)
    ).rows[0]!.id;
    await pool.query(
      `INSERT INTO agent_plugins (agent_id, plugin_id, config) VALUES
         ($1, $2, '{"custom_terms": "Projekt Falke; Müller GmbH", "mask_user_prompt": "on"}'),
         ($1, $3, '{"verifier_enabled": "true", "verifier_mode": "enforce", "verifier_max_retries": 2, "graph_tenant_id": "t1"}'),
         ($1, '@acme/crm', '{"_privacy_mode": "guarded", "url": "https://crm.invalid"}'),
         ($1, '@acme/wiki', '{"_privacy_mode": "bypass"}'),
         ($1, '@acme/mail', '{"_privacy_mode": "per_tool", "_privacy_bypass_scopes": ["mail_list"]}')`,
      [agentId, FORMER_SHIELD, FORMER_FACT_CHECK],
    );
    await pool.query(
      `INSERT INTO plugin_kernel_capability_grants (plugin_id, capability, granted_by) VALUES ($1, 'turn.observe', 'admin@example.invalid')`,
      [FORMER_SHIELD],
    );
    await pool.query(
      `INSERT INTO mcp_call_log (server_name, tool_name, caller_kind, caller_agent, ok, duration_ms)
       VALUES ('srv', 'echo', 'agent', $1, true, 1), ('srv', 'echo', 'agent', '@acme/crm', true, 1)`,
      [FORMER_FACT_CHECK],
    );

    const migration = await readFile(resolve(CORE_DIR, CORE_FILE), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('the agent keeps both bindings under the new ids, with the shield settings untouched', async () => {
    const rows = await pool.query<{ plugin_id: string; config: Record<string, unknown> }>(
      `SELECT plugin_id, config FROM agent_plugins WHERE agent_id = $1 ORDER BY plugin_id`,
      [agentId],
    );
    const byId = new Map(rows.rows.map((r) => [r.plugin_id, r.config]));
    assert.ok(!byId.has(FORMER_SHIELD) && !byId.has(FORMER_FACT_CHECK), 'no binding is left under a former id');
    assert.deepEqual(byId.get(SHIELD), { custom_terms: 'Projekt Falke; Müller GmbH', mask_user_prompt: 'on' });
  });

  it('an enforcing fact check stays enforcing: its setup keys carry the new names', async () => {
    const row = await pool.query<{ config: Record<string, unknown> }>(
      `SELECT config FROM agent_plugins WHERE agent_id = $1 AND plugin_id = $2`,
      [agentId, FACT_CHECK],
    );
    assert.deepEqual(row.rows[0]?.config, {
      fact_check_enabled: 'true',
      fact_check_mode: 'enforce',
      fact_check_max_retries: 2,
      graph_tenant_id: 't1',
    });
  });

  it('the stored default privacy mode is renamed, the other modes are not touched', async () => {
    const rows = await pool.query<{ plugin_id: string; config: Record<string, unknown> }>(
      `SELECT plugin_id, config FROM agent_plugins WHERE plugin_id LIKE '@acme/%' ORDER BY plugin_id`,
    );
    assert.deepEqual(
      rows.rows.map((r) => [r.plugin_id, r.config]),
      [
        ['@acme/crm', { _privacy_mode: 'shielded', url: 'https://crm.invalid' }],
        ['@acme/mail', { _privacy_mode: 'per_tool', _privacy_bypass_scopes: ['mail_list'] }],
        ['@acme/wiki', { _privacy_mode: 'bypass' }],
      ],
    );
  });

  it('no core table holds a former id in an id column', async () => {
    const columns = await pool.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = $1 AND data_type = 'text'
          AND column_name IN ('plugin_id', 'producer', 'owner_ref', 'caller_agent', 'asked_by')
          AND table_name NOT IN ('admin_audit')`,
      [SCHEMA],
    );
    assert.ok(columns.rows.length > 5, 'the id columns were found');
    for (const { table_name, column_name } of columns.rows) {
      const hit = await pool.query(
        `SELECT 1 FROM ${SCHEMA}.${table_name} WHERE ${column_name} = ANY($1::text[]) LIMIT 1`,
        [[FORMER_SHIELD, FORMER_FACT_CHECK]],
      );
      assert.equal(hit.rowCount, 0, `${table_name}.${column_name} still holds a former id`);
    }
    const grant = await pool.query<{ plugin_id: string }>(`SELECT plugin_id FROM plugin_kernel_capability_grants`);
    assert.deepEqual(grant.rows, [{ plugin_id: SHIELD }], 'the grant follows the plugin: deny-by-default would drop it');
    const log = await pool.query<{ caller_agent: string }>(`SELECT caller_agent FROM mcp_call_log ORDER BY caller_agent`);
    assert.deepEqual(
      log.rows.map((r) => r.caller_agent),
      ['@acme/crm', FACT_CHECK],
    );
  });
});

describe('knowledge-graph migration 0043 — fact check tables', { skip: !pgAvailable }, () => {
  const SCHEMA = `shield_rename_kg_${String(process.pid)}`;
  let pool: Pool;
  const apply = async (file: string): Promise<void> => {
    await pool.query(await readFile(resolve(KG_DIR, file), 'utf8'));
  };

  before(async () => {
    pool = await freshSchema(SCHEMA);
    // The world before 0043, as far as the fact check is concerned.
    await apply('0012_verifier_tables.sql');
    await apply('0028_token_usage.sql');
    await apply('0034_verifier_verdict_reason.sql');
    await pool.query(
      `INSERT INTO verifier_verdicts (tenant, run_id, status, mode, reason) VALUES ('t1', 'run-old', 'blocked', 'enforce', 'contradiction')`,
    );
    await pool.query(
      `INSERT INTO verifier_contradictions (tenant, run_id, claim_id, claim_text, claim_type, source) VALUES ('t1', 'run-old', 'c_1', 'x', 'amount', 'odoo')`,
    );
    await pool.query(
      `INSERT INTO token_usage (source, model) VALUES ('verifier', 'm'), ('verifier', 'm'), ('extras', 'm'), ('helper verifier-like', 'm')`,
    );
    await apply(KG_FILE);
    await apply(KG_FILE);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  async function relations(): Promise<string[]> {
    const res = await pool.query<{ relname: string }>(
      `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1 AND (c.relname LIKE '%verifier%' OR c.relname LIKE '%fact_check%') ORDER BY c.relname`,
      [SCHEMA],
    );
    return res.rows.map((r) => r.relname);
  }

  it('renames both tables with their indexes, keys and sequences, and keeps the rows', async () => {
    assert.deepEqual(await relations(), [
      'fact_check_contradictions',
      'fact_check_contradictions_id_seq',
      'fact_check_contradictions_pkey',
      'fact_check_verdicts',
      'fact_check_verdicts_id_seq',
      'fact_check_verdicts_pkey',
      'idx_fact_check_contradictions_agent',
      'idx_fact_check_contradictions_run',
      'idx_fact_check_verdicts_created',
      'idx_fact_check_verdicts_run',
    ]);
    const verdict = await pool.query(`SELECT status, mode, reason FROM fact_check_verdicts WHERE run_id = 'run-old'`);
    assert.deepEqual(verdict.rows, [{ status: 'blocked', mode: 'enforce', reason: 'contradiction' }]);
    const contradictions = await pool.query(`SELECT count(*)::int AS n FROM fact_check_contradictions`);
    assert.equal(contradictions.rows[0]?.n, 1);
  });

  it('the store of the fact check writes to the renamed tables', async () => {
    const store = new FactCheckStore({ pool, tenant: 't1', log: () => undefined });
    await store.persist({
      input: { runId: 'run-new', userMessage: 'Frage', answer: '' },
      verdict: { status: 'skipped', reason: 'no_trigger', claims: [], latencyMs: 1 },
      mode: 'enforce',
      retryCount: 0,
    });
    const rows = await pool.query<{ run_id: string }>(`SELECT run_id FROM fact_check_verdicts ORDER BY id`);
    assert.deepEqual(
      rows.rows.map((r) => r.run_id),
      ['run-old', 'run-new'],
    );
  });

  it('moves the usage label, and only the exact one', async () => {
    const rows = await pool.query<{ source: string; n: number }>(
      `SELECT source, count(*)::int AS n FROM token_usage GROUP BY source ORDER BY source`,
    );
    assert.deepEqual(rows.rows, [
      { source: 'extras', n: 1 },
      { source: 'fact-check', n: 2 },
      { source: 'helper verifier-like', n: 1 },
    ]);
  });

  it('survives the re-apply pass: former tables that 0012 re-created empty are removed, rows stay', async () => {
    await apply('0012_verifier_tables.sql');
    await apply('0034_verifier_verdict_reason.sql');
    await apply(KG_FILE);
    const left = (await relations()).filter((name) => name.includes('verifier'));
    assert.deepEqual(left, []);
    const rows = await pool.query(`SELECT count(*)::int AS n FROM fact_check_verdicts`);
    assert.equal(rows.rows[0]?.n, 2);
  });
});

describe('memory migration 0002 — chat session keys', { skip: !pgAvailable }, () => {
  const SCHEMA = `shield_rename_mem_${String(process.pid)}`;
  let pool: Pool;
  const PATH_OLD = '/memories/chat-sessions/old.json';
  const PATH_NEW = '/memories/chat-sessions/new.json';
  const PATH_BROKEN = '/memories/chat-sessions/broken.json';
  const PATH_OTHER = '/memories/notes/verifier.json';
  const SUMMARY = { status: 'blocked', badge: 'failed' };
  const RECEIPT = { verifierEgress: { requests: 2, maskedSpans: [] } };

  before(async () => {
    pool = await freshSchema(SCHEMA);
    await pool.query(await readFile(resolve(MEMORY_DIR, '0001_memory_files.sql'), 'utf8'));
    const put = (virtualPath: string, content: string): Promise<unknown> =>
      pool.query(`INSERT INTO memory_files (virtual_path, content, size_bytes) VALUES ($1, $2, $3)`, [
        virtualPath,
        content,
        Buffer.byteLength(content),
      ]);
    await put(
      PATH_OLD,
      JSON.stringify({
        id: 'old',
        title: 'Größe',
        messages: [
          { id: 'u1', role: 'user', content: 'Frage' },
          { id: 'a1', role: 'assistant', content: 'Hinweis', verifier: SUMMARY, verifierBlocked: true, privacyReceipt: RECEIPT },
          { id: 'a2', role: 'assistant', content: 'ok', verifier: { status: 'approved', badge: 'verified' } },
        ],
      }),
    );
    await put(PATH_NEW, JSON.stringify({ id: 'new', messages: [{ id: 'a', role: 'assistant', content: 'x', factCheck: SUMMARY }] }));
    await put(PATH_BROKEN, '{"messages": [{"verifier": ');
    await put(PATH_OTHER, JSON.stringify({ messages: [{ verifier: 'not a chat session' }] }));
    const migration = await readFile(resolve(MEMORY_DIR, MEMORY_FILE), 'utf8');
    await pool.query(migration);
    await pool.query(migration);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  async function read(virtualPath: string): Promise<{ content: string; size_bytes: number }> {
    const res = await pool.query<{ content: string; size_bytes: number }>(
      `SELECT content, size_bytes FROM memory_files WHERE virtual_path = $1`,
      [virtualPath],
    );
    return res.rows[0]!;
  }

  it('a stored session keeps its badge and its withheld mark under the new keys', async () => {
    const row = await read(PATH_OLD);
    const doc = JSON.parse(row.content) as { title: string; messages: Array<Record<string, unknown>> };
    assert.equal(doc.title, 'Größe');
    assert.deepEqual(doc.messages[0], { id: 'u1', role: 'user', content: 'Frage' });
    assert.deepEqual(doc.messages[1], {
      id: 'a1',
      role: 'assistant',
      content: 'Hinweis',
      factCheck: SUMMARY,
      factCheckBlocked: true,
      privacyReceipt: RECEIPT,
    });
    assert.deepEqual(doc.messages[2]?.['factCheck'], { status: 'approved', badge: 'verified' });
    assert.equal(row.size_bytes, Buffer.byteLength(row.content));
  });

  it('leaves everything else as it was', async () => {
    assert.deepEqual(JSON.parse((await read(PATH_NEW)).content), {
      id: 'new',
      messages: [{ id: 'a', role: 'assistant', content: 'x', factCheck: SUMMARY }],
    });
    assert.equal((await read(PATH_BROKEN)).content, '{"messages": [{"verifier": ');
    assert.deepEqual(JSON.parse((await read(PATH_OTHER)).content), { messages: [{ verifier: 'not a chat session' }] });
  });
});
