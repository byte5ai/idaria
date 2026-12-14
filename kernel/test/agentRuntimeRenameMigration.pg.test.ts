/**
 * The agent runtime's names in stored data, against a real Postgres with rows
 * that exist before the migrations run:
 *
 *   - the core ledger under its former name is adopted by the migrator before
 *     it reads it: the applied history is kept, nothing is applied again, and
 *     the old table is gone;
 *   - core 0162 moves the per-agent private memory tree in `memory_files` and
 *     in the labels keyed by a file's path, refuses to overwrite a file that
 *     already exists under the new path, and is a no-op without the memory
 *     store's table;
 *   - the knowledge-graph backfill moves the usage source, the tool-call context and
 *     the paths quoted in graph properties;
 *   - routines 0016 moves the routine target's profile key whatever the
 *     handle's column is called;
 *   - each file applied twice, like schema CI does.
 *
 * Own schema (search_path pinned) so parallel pg suites never collide.
 */

import { strict as assert } from 'node:assert';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { applyCoreMigrations } from '../packages/harness-agent-runtime/src/registry/migrator.js';
import { CORE_LEDGER, RETIRED_CORE_LEDGER } from '../packages/harness-agent-runtime/src/registry/retiredCoreLedger.js';
import {
  BACKFILL_LEDGER_ID,
  runAgentRuntimeNamesBackfill,
  startAgentRuntimeNamesBackfill,
} from '../packages/harness-knowledge-graph-neon/src/agentRuntimeNamesBackfill.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'agentRuntimeRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_MIGRATIONS = resolve(HERE, '..', 'migrations');
const CORE_FILE = '0162_agent_runtime_names.sql';
const ROUTINES_FILE = resolve(HERE, '..', 'src/plugins/routines/migrations/0016_routine_target_agent_profile.sql');
const RUN_TRACE_FILE = resolve(HERE, '..', 'src/plugins/routines/migrations/0017_routine_run_trace_agent_names.sql');
const MEMORY_FILES_DDL = resolve(HERE, '..', 'packages/harness-memory-postgres/src/migrations/0001_memory_files.sql');

const OLD_TREE = '/memories/orchestrators';
const NEW_TREE = '/memories/private';
const OLD_PROFILE_KEY = 'orchestratorProfile';
const OLD_SOURCE = 'orchestrator';
const OLD_TOOL_CALLS_KEY = 'orchestratorToolCalls';

function scratch(name: string): string {
  return `agent_runtime_${name}_${String(process.pid)}`;
}

async function freshPool(schema: string): Promise<Pool> {
  const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
  await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await bootstrap.query(`CREATE SCHEMA ${schema}`);
  await bootstrap.end();
  return new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${schema},public` });
}

async function dropSchema(schema: string): Promise<void> {
  const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
  await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await bootstrap.end();
}

describe('the core ledger under its former name is adopted, not recreated', { skip: !pgAvailable }, () => {
  const schema = scratch('ledger');
  let pool: Pool;
  let dir: string;

  before(async () => {
    pool = await freshPool(schema);
    dir = await mkdtemp(join(tmpdir(), 'core-ledger-'));
    // Applying this one again would fail: the table it creates exists.
    await writeFile(join(dir, '0001_first.sql'), 'CREATE TABLE ledger_probe (id INT PRIMARY KEY);\n');
    await writeFile(join(dir, '0002_second.sql'), 'ALTER TABLE ledger_probe ADD COLUMN note TEXT;\n');
    await pool.query('CREATE TABLE ledger_probe (id INT PRIMARY KEY)');
    await pool.query(
      `CREATE TABLE ${RETIRED_CORE_LEDGER} (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`,
    );
    await pool.query(`INSERT INTO ${RETIRED_CORE_LEDGER} (id) VALUES ('0001_first.sql')`);
  });

  after(async () => {
    await pool.end();
    await rm(dir, { recursive: true, force: true });
    await dropSchema(schema);
  });

  it('keeps the applied history, applies only what is owed, and leaves no table under the old name', async () => {
    const applied: string[] = [];
    await applyCoreMigrations(pool, (m) => applied.push(m), dir);
    assert.deepEqual(
      applied.filter((m) => m.includes('applying migration')).map((m) => m.split(' ').at(-1)),
      ['0002_second.sql'],
      'the file recorded under the old ledger name is not applied again',
    );
    const ledger = await pool.query<{ id: string }>(`SELECT id FROM ${CORE_LEDGER} ORDER BY id`);
    assert.deepEqual(ledger.rows.map((r) => r.id), ['0001_first.sql', '0002_second.sql']);
    const old = await pool.query<{ t: string | null }>('SELECT to_regclass($1) AS t', [`${schema}.${RETIRED_CORE_LEDGER}`]);
    assert.equal(old.rows[0]!.t, null);
  });

  it('a second boot finds nothing to do', async () => {
    const applied: string[] = [];
    await applyCoreMigrations(pool, (m) => applied.push(m), dir);
    assert.deepEqual(applied, []);
  });

  it('refuses to guess when both ledgers exist', async () => {
    await pool.query(`CREATE TABLE ${RETIRED_CORE_LEDGER} (id TEXT PRIMARY KEY)`);
    await assert.rejects(applyCoreMigrations(pool, () => undefined, dir), /both .* exist/);
    await pool.query(`DROP TABLE ${RETIRED_CORE_LEDGER}`);
  });
});

describe('migration 0162 — the private memory tree', { skip: !pgAvailable }, () => {
  const schema = scratch('core');
  let pool: Pool;
  let sql: string;

  before(async () => {
    pool = await freshPool(schema);
    sql = await readFile(resolve(CORE_MIGRATIONS, CORE_FILE), 'utf8');
    // The world before 0162: every earlier core migration.
    const earlier = (await readdir(CORE_MIGRATIONS)).filter((f) => f.endsWith('.sql') && f < CORE_FILE).sort();
    for (const f of earlier) await pool.query(await readFile(resolve(CORE_MIGRATIONS, f), 'utf8'));
  });

  after(async () => {
    await pool.end();
    await dropSchema(schema);
  });

  it('is a no-op on an instance without the memory store table', async () => {
    await pool.query(sql);
  });

  it('moves files and their labels, keeps everything else, and is idempotent', async () => {
    await pool.query(await readFile(MEMORY_FILES_DDL, 'utf8'));
    await pool.query(
      `INSERT INTO memory_files (virtual_path, content, size_bytes) VALUES
         ($1, 'note', 4), ($2, 'plugin', 6), ($3, 'tomb', 4), ('/memories/core/rules.md', 'rules', 5),
         ('/memories/contexts/mira/x.md', 'ctx', 3)`,
      [`${OLD_TREE}/mira/notes/a.md`, `${OLD_TREE}/mira/plugins/@idaria/x/state.json`, `${OLD_TREE}/_deleted-1-mira/b.md`],
    );
    await pool.query(
      `INSERT INTO discretion_labels (subject_kind, subject_id, agent_slug, labels) VALUES
         ('memory_file', $1, 'mira', '[{"kind":"sensitivity","level":"internal"}]'),
         ('memory_file', '/memories/core/rules.md', NULL, '[]'),
         ('turn', $2, 'mira', '[]')`,
      [`${OLD_TREE}/mira/notes/a.md`, `turn-that-quotes-${OLD_TREE}/x`],
    );

    await pool.query(sql);
    await pool.query(sql);

    const files = await pool.query<{ virtual_path: string; content: string }>(
      'SELECT virtual_path, content FROM memory_files ORDER BY virtual_path',
    );
    assert.deepEqual(
      files.rows.map((r) => `${r.virtual_path}=${r.content}`),
      [
        '/memories/contexts/mira/x.md=ctx',
        '/memories/core/rules.md=rules',
        `${NEW_TREE}/_deleted-1-mira/b.md=tomb`,
        `${NEW_TREE}/mira/notes/a.md=note`,
        `${NEW_TREE}/mira/plugins/@idaria/x/state.json=plugin`,
      ],
    );
    const labels = await pool.query<{ subject_kind: string; subject_id: string }>(
      'SELECT subject_kind, subject_id FROM discretion_labels ORDER BY subject_kind, subject_id',
    );
    assert.deepEqual(
      labels.rows.map((r) => `${r.subject_kind}:${r.subject_id}`),
      ['memory_file:/memories/core/rules.md', `memory_file:${NEW_TREE}/mira/notes/a.md`, `turn:turn-that-quotes-${OLD_TREE}/x`],
      'only labels keyed by a memory file follow the tree',
    );
  });

  it('never overwrites a file that already exists under the new path', async () => {
    await pool.query(`INSERT INTO memory_files (virtual_path, content, size_bytes) VALUES ($1, 'old', 3)`, [
      `${OLD_TREE}/mira/notes/a.md`,
    ]);
    await assert.rejects(pool.query(sql), /cannot move to \/memories\/private/);
    const kept = await pool.query<{ content: string }>('SELECT content FROM memory_files WHERE virtual_path = $1', [
      `${NEW_TREE}/mira/notes/a.md`,
    ]);
    assert.equal(kept.rows[0]!.content, 'note');
    await pool.query('DELETE FROM memory_files WHERE virtual_path = $1', [`${OLD_TREE}/mira/notes/a.md`]);
  });
});

describe('knowledge-graph backfill and routines 0016 / 0017 — stored values', { skip: !pgAvailable }, () => {
  const schema = scratch('values');
  let pool: Pool;

  before(async () => {
    pool = await freshPool(schema);
    // Old-shaped tables, reduced to the columns the rewrites touch.
    await pool.query('CREATE TABLE _graph_migrations (id TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())');
    await pool.query('CREATE TABLE token_usage (id BIGSERIAL PRIMARY KEY, source TEXT NOT NULL)');
    await pool.query(
      `CREATE TABLE graph_nodes (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), seq SERIAL, type TEXT NOT NULL, properties JSONB NOT NULL DEFAULT '{}')`,
    );
    await pool.query('CREATE TABLE routines (id SERIAL PRIMARY KEY, chat_ref JSONB NOT NULL, originator JSONB NULL)');
    await pool.query('CREATE TABLE routine_runs (id SERIAL PRIMARY KEY, run_trace JSONB NULL)');
    await pool.query(
      `INSERT INTO token_usage (source) VALUES ($1), ('helper research'), ('fact-check'), ($1), ($1), ($1), ($1)`,
      [OLD_SOURCE],
    );
    await pool.query(
      `INSERT INTO graph_nodes (type, properties) VALUES
         ('ToolCall', $1), ('ToolCall', '{"agentContext":"research","toolName":"x"}'),
         ('Turn', $2), ('MemoryFile', $3), ('Turn', $4), ('ToolCall', $1), ('ToolCall', $1), ('Entity', '{}')`,
      [
        JSON.stringify({ agentContext: OLD_SOURCE, toolName: 'memory' }),
        JSON.stringify({ agentContext: OLD_SOURCE }),
        JSON.stringify({ path: `${OLD_TREE}/mira/a.md`, size: 3 }),
        JSON.stringify({ answer: `I saved it under "${OLD_TREE}/mira/a.md" for you.` }),
      ],
    );
    await pool.query(`INSERT INTO routines (chat_ref, originator) VALUES ($1, NULL), ($2, '{"kind":"account"}'), ('[]', NULL)`, [
      JSON.stringify({ channel: 'teams', [OLD_PROFILE_KEY]: 'inherit' }),
      JSON.stringify({ channel: 'teams' }),
    ]);
  });

  after(async () => {
    await pool.end();
    await dropSchema(schema);
  });

  const nodesNow = async (): Promise<Array<[string, Record<string, unknown>]>> =>
    (
      await pool.query<{ type: string; properties: Record<string, unknown> }>('SELECT type, properties FROM graph_nodes ORDER BY seq')
    ).rows.map((r) => [r.type, r.properties]);

  it('a stopped backfill records nothing and the next run continues where rows are left', async () => {
    let batches = 0;
    const first = await runAgentRuntimeNamesBackfill(pool, { batchSize: 2, pauseMs: 0, stopped: () => batches++ >= 1 });
    assert.equal(first.outcome, 'stopped');
    assert.equal(first.usageRows, 2);
    const ledger = await pool.query('SELECT 1 FROM _graph_migrations WHERE id = $1', [BACKFILL_LEDGER_ID]);
    assert.equal(ledger.rows.length, 0);
  });

  it('the backfill moves the usage source, the tool-call context and file references, in batches', async () => {
    const logged: string[] = [];
    const run = await runAgentRuntimeNamesBackfill(pool, { batchSize: 2, pauseMs: 0, log: (m) => logged.push(m) });
    assert.deepEqual(run, { outcome: 'completed', usageRows: 3, nodes: 4 });
    assert.match(logged.join('\n'), /3 usage row\(s\), 4 graph node\(s\)/);
    const sources = await pool.query<{ source: string }>('SELECT source FROM token_usage ORDER BY id');
    assert.deepEqual(
      sources.rows.map((r) => r.source),
      ['agent-runtime', 'helper research', 'fact-check', 'agent-runtime', 'agent-runtime', 'agent-runtime', 'agent-runtime'],
    );
    assert.deepEqual(await nodesNow(), [
      ['ToolCall', { agentContext: 'agent-runtime', toolName: 'memory' }],
      ['ToolCall', { agentContext: 'research', toolName: 'x' }],
      // A property of the same name on another node type is not the tool-call context.
      ['Turn', { agentContext: OLD_SOURCE }],
      ['MemoryFile', { path: `${NEW_TREE}/mira/a.md`, size: 3 }],
      // Text that quotes the old tree is a stored answer and stays as written.
      ['Turn', { answer: `I saved it under "${OLD_TREE}/mira/a.md" for you.` }],
      ['ToolCall', { agentContext: 'agent-runtime', toolName: 'memory' }],
      ['ToolCall', { agentContext: 'agent-runtime', toolName: 'memory' }],
      ['Entity', {}],
    ]);
  });

  it('a finished backfill is recorded and later starts do no work', async () => {
    await pool.query(`INSERT INTO token_usage (source) VALUES ($1)`, [OLD_SOURCE]);
    const again = await runAgentRuntimeNamesBackfill(pool, { batchSize: 2, pauseMs: 0 });
    assert.deepEqual(again, { outcome: 'done', usageRows: 0, nodes: 0 });
    await pool.query('DELETE FROM token_usage WHERE source = $1', [OLD_SOURCE]);
  });

  it('a failing backfill never rejects into the plugin start; it logs and waits for the next boot', async () => {
    // Only the empty schema on the search path: other suites put the graph
    // tables into `public`, and the backfill would find them there.
    const schema = scratch('nograph');
    await (await freshPool(schema)).end();
    const broken = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${schema}` });
    try {
      const logged: string[] = [];
      const stop = startAgentRuntimeNamesBackfill(broken, { log: (m) => logged.push(m) });
      assert.equal(typeof stop, 'function');
      for (let i = 0; i < 100 && logged.length === 0; i += 1) await new Promise((r) => setTimeout(r, 20));
      assert.match(logged.join('\n'), /did not finish .* it continues on the next start/);
      stop();
    } finally {
      await broken.end();
    }
  });

  it('no migration file of the knowledge-graph series rewrites these rows inside the 10-second activation', async () => {
    const dir = resolve(HERE, '..', 'packages/harness-knowledge-graph-neon/src/migrations');
    const files = (await readdir(dir)).filter((f) => f.endsWith('.sql') && f > '0044');
    for (const f of files) {
      const sql = (await readFile(join(dir, f), 'utf8')).replace(/--.*$/gm, '');
      assert.doesNotMatch(sql, /UPDATE\s+(graph_nodes|token_usage)\b/i, `${f} rewrites a table that grows with the instance`);
    }
  });

  it('0017 moves the key and the runtime\'s own context in stored run traces; twice changes nothing', async () => {
    const oldTrace = {
      turnId: 't-1',
      iterations: 2,
      [OLD_TOOL_CALLS_KEY]: [
        { callId: 'c1', toolName: 'memory', agentContext: OLD_SOURCE },
        { callId: 'c2', toolName: 'graph', agentContext: OLD_SOURCE, isError: false },
      ],
      agentInvocations: [{ agentName: 'research', toolCalls: [{ callId: 'c3', toolName: 'search', agentContext: 'research' }] }],
    };
    await pool.query(`INSERT INTO routine_runs (run_trace) VALUES ($1), (NULL), ($2), ($3), ($4)`, [
      JSON.stringify(oldTrace),
      JSON.stringify({ turnId: 't-2', agentToolCalls: [{ callId: 'n1', agentContext: 'agent-runtime' }] }),
      JSON.stringify({ turnId: 't-3', [OLD_TOOL_CALLS_KEY]: [{ callId: 'o' }], agentToolCalls: [{ callId: 'kept' }] }),
      JSON.stringify({ turnId: 't-4', [OLD_TOOL_CALLS_KEY]: [] }),
    ]);
    const sql = await readFile(RUN_TRACE_FILE, 'utf8');
    await pool.query(sql);
    const once = await pool.query<{ run_trace: unknown }>('SELECT run_trace FROM routine_runs ORDER BY id');
    await pool.query(sql);
    const twice = await pool.query<{ run_trace: unknown }>('SELECT run_trace FROM routine_runs ORDER BY id');
    assert.deepEqual(twice.rows, once.rows);
    assert.deepEqual(once.rows.map((r) => r.run_trace), [
      {
        turnId: 't-1',
        iterations: 2,
        agentToolCalls: [
          { callId: 'c1', toolName: 'memory', agentContext: 'agent-runtime' },
          { callId: 'c2', toolName: 'graph', agentContext: 'agent-runtime', isError: false },
        ],
        agentInvocations: [{ agentName: 'research', toolCalls: [{ callId: 'c3', toolName: 'search', agentContext: 'research' }] }],
      },
      null,
      { turnId: 't-2', agentToolCalls: [{ callId: 'n1', agentContext: 'agent-runtime' }] },
      { turnId: 't-3', agentToolCalls: [{ callId: 'kept' }] },
      { turnId: 't-4', agentToolCalls: [] },
    ]);
  });

  it('0016 renames the profile key and keeps its value; twice changes nothing', async () => {
    const sql = await readFile(ROUTINES_FILE, 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    const rows = await pool.query<{ chat_ref: unknown; originator: unknown }>(
      'SELECT chat_ref, originator FROM routines ORDER BY id',
    );
    assert.deepEqual(rows.rows.map((r) => r.chat_ref), [{ channel: 'teams', agentProfile: 'inherit' }, { channel: 'teams' }, []]);
    assert.deepEqual(rows.rows[1]!.originator, { kind: 'account' });
  });

  it('0016 finds the handle whatever its column is called', async () => {
    await pool.query('ALTER TABLE routines RENAME COLUMN chat_ref TO delivery_handle');
    await pool.query(`INSERT INTO routines (delivery_handle) VALUES ($1)`, [JSON.stringify({ [OLD_PROFILE_KEY]: 'bare' })]);
    await pool.query(await readFile(ROUTINES_FILE, 'utf8'));
    const row = await pool.query<{ delivery_handle: unknown }>('SELECT delivery_handle FROM routines ORDER BY id DESC LIMIT 1');
    assert.deepEqual(row.rows[0]!.delivery_handle, { agentProfile: 'bare' });
  });
});
