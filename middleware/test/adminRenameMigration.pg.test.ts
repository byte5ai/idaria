import { strict as assert } from 'node:assert';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import { Client } from 'pg';

import { probePgTest } from './_helpers/pgTestDb.js';

// The administrator is `admin` in code: core migration 0160 against data in
// the shape the files before it wrote.
//
// The series is applied into a schema of its own (search_path), from the real
// files up to the one before the rename, so the old shape is the one
// production has and not a copy typed into this test. The schema is dropped at
// the end; nothing outside it is touched. The old names are spelled here only
// to seed that shape and to prove they are gone.

const HERE = dirname(fileURLToPath(import.meta.url));
const CORE_DIR = join(HERE, '../migrations');
const FILE = '0160_admin_names.sql';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'adminRenameMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

async function inFreshSchema(run: (db: Client) => Promise<void>): Promise<void> {
  const schema = `adm_mig_${randomBytes(6).toString('hex')}`;
  const db = new Client({ connectionString: PG_URL });
  await db.connect();
  try {
    await db.query(`CREATE SCHEMA ${schema}`);
    // The schema alone: with `public` behind it, the rename would see the
    // tables of other suites and take its own for done.
    await db.query(`SET search_path TO ${schema}`);
    await run(db);
  } finally {
    await db.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
    await db.end();
  }
}

async function relationExists(db: Client, name: string): Promise<boolean> {
  const r = await db.query<{ oid: string | null }>('SELECT to_regclass($1)::text AS oid', [name]);
  return r.rows[0]?.oid !== null;
}

async function checkOf(db: Client, constraint: string): Promise<string> {
  const r = await db.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname = $1 AND connamespace = current_schema()::regnamespace`,
    [constraint],
  );
  return r.rows[0]?.def ?? '';
}

const OLD_INDEXES = ['key', 'count', 'plugin', 'person', 'decided'].map((n) => `operator_direct_sends_${n}_idx`);
const NEW_INDEXES = ['key', 'count', 'plugin', 'person', 'decided'].map((n) => `admin_direct_sends_${n}_idx`);

interface Seeded {
  readonly sendId: string;
  readonly jobId: string;
  readonly maintenanceId: string;
  readonly agentId: string;
  readonly pausedByAdmin: string;
  readonly pausedByBudget: string;
  readonly overridden: string;
  readonly declared: string;
}

async function seedOldShape(db: Client): Promise<Seeded> {
  const agent = await db.query<{ id: string }>(
    `INSERT INTO agents (slug, name) VALUES ('belegbert', 'Belegbert') RETURNING id`,
  );
  const agentId = agent.rows[0]!.id;

  const send = await db.query<{ id: string }>(
    `INSERT INTO operator_direct_sends
       (plugin_id, agent_slug, channel_type, person_id, outcome, idempotency_key_hash, request_hash, key_held)
     VALUES ('@t/pleo', 'belegbert', 'teams', $1, 'delivered', 'k1', 'r1', true) RETURNING id`,
    [randomUUID()],
  );

  const jobId = randomUUID();
  const maintenanceId = randomUUID();
  await db.query(
    `INSERT INTO model_work_runs (id, context_kind, job_kind, started_by, budget_calls, deadline_at)
     VALUES ($1, 'operator_job', 'issue_preview', 'ann@example.com', 5, now() + interval '1 hour'),
            ($2, 'maintenance_run', 'embedding_backfill', NULL, 5, now() + interval '1 hour')`,
    [jobId, maintenanceId],
  );

  await db.query(
    `INSERT INTO conversation_room_access (channel_type, conversation_id, agent_id, principal, given_by, how, source)
     VALUES ('teams', 'room-1', $1, 'user:ann', 'user:root', 'operator', 'invitation'),
            ('teams', 'room-1', $1, 'user:ben', 'user:ann', 'invited', 'invitation'),
            ('teams', 'room-1', $1, 'user:cat', 'user:root', 'bound', 'binding')`,
    [agentId],
  );

  const candidates = await db.query<{ id: string; decision_basis: string }>(
    `INSERT INTO privacy_field_candidates (tool_name, field_path, value_shape, decision_basis)
     VALUES ('odoo_read', 'x_note', 'text', 'operator_override'),
            ('odoo_read', 'x_code', 'text', 'plugin_declared'),
            ('odoo_read', 'x_open', 'text', NULL)
     RETURNING id, decision_basis`,
  );

  const triggers = await db.query<{ id: string; pause_reason: string }>(
    `INSERT INTO agent_triggers
       (agent_id, agent_slug, kind, purpose, context_kind, context_id, fire_at, actions, until,
        state, pause_reason, budget_per_firing_usd, budget_total_usd, model_calls_per_firing, created_by)
     VALUES ($1, 'belegbert', 'wake_at', 'p', 'task', 't1', now(), '[]', now() + interval '1 day',
             'paused', 'operator', 1, 1, 1, 'agent'),
            ($1, 'belegbert', 'wake_at', 'p', 'task', 't2', now(), '[]', now() + interval '1 day',
             'paused', 'budget', 1, 1, 1, 'agent')
     RETURNING id, pause_reason`,
    [agentId],
  );

  return {
    sendId: send.rows[0]!.id,
    jobId,
    maintenanceId,
    agentId,
    pausedByAdmin: triggers.rows.find((r) => r.pause_reason === 'operator')!.id,
    pausedByBudget: triggers.rows.find((r) => r.pause_reason === 'budget')!.id,
    overridden: candidates.rows.find((r) => r.decision_basis === 'operator_override')!.id,
    declared: candidates.rows.find((r) => r.decision_basis === 'plugin_declared')!.id,
  };
}

async function assertNewShape(db: Client, ids: Seeded): Promise<void> {
  // Nothing of the send log's schema keeps the old table name: table, indexes, key and CHECKs.
  const oldNames = await db.query<{ name: string }>(
    `SELECT conname AS name FROM pg_constraint
      WHERE conrelid = to_regclass('admin_direct_sends') AND conname LIKE 'operator%'
     UNION ALL
     SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = current_schema() AND c.relname LIKE 'operator\\_direct\\_sends%'`,
  );
  assert.deepEqual(oldNames.rows, []);
  assert.match(await checkOf(db, 'admin_direct_sends_outcome_check'), /outcome/);
  assert.equal(await relationExists(db, 'operator_direct_sends'), false, 'the old table is gone');
  for (const gone of OLD_INDEXES) assert.equal(await relationExists(db, gone), false, `${gone} is gone`);
  for (const there of NEW_INDEXES) assert.equal(await relationExists(db, there), true, `${there} exists`);
  assert.equal(await relationExists(db, 'admin_direct_sends_pkey'), true);
  assert.equal(await relationExists(db, 'operator_direct_sends_pkey'), false);

  const sends = await db.query<{ id: string; key_held: boolean }>('SELECT id, key_held FROM admin_direct_sends');
  assert.deepEqual(sends.rows, [{ id: ids.sendId, key_held: true }], 'the send log keeps its rows');
  // The partial unique index still guards a held idempotency key.
  await assert.rejects(
    db.query(
      `INSERT INTO admin_direct_sends
         (plugin_id, agent_slug, channel_type, person_id, outcome, idempotency_key_hash, request_hash, key_held)
       VALUES ('@t/pleo', 'belegbert', 'teams', $1, 'delivered', 'k1', 'r1', true)`,
      [randomUUID()],
    ),
    /admin_direct_sends_key_idx/,
  );

  const runs = await db.query<{ id: string; context_kind: string }>('SELECT id, context_kind FROM model_work_runs');
  assert.deepEqual(
    new Map(runs.rows.map((r) => [r.id, r.context_kind])),
    new Map([
      [ids.jobId, 'admin_job'],
      [ids.maintenanceId, 'maintenance_run'],
    ]),
  );
  assert.match(await checkOf(db, 'model_work_runs_context_kind_check'), /'admin_job'/);
  assert.doesNotMatch(await checkOf(db, 'model_work_runs_context_kind_check'), /operator/);
  await assert.rejects(
    db.query(
      `INSERT INTO model_work_runs (id, context_kind, job_kind, budget_calls, deadline_at)
       VALUES ($1, 'operator_job', 'x', 1, now())`,
      [randomUUID()],
    ),
    /model_work_runs_context_kind_check/,
  );

  const access = await db.query<{ principal: string; how: string }>(
    'SELECT principal, how FROM conversation_room_access ORDER BY principal',
  );
  assert.deepEqual(access.rows, [
    { principal: 'user:ann', how: 'admin' },
    { principal: 'user:ben', how: 'invited' },
    { principal: 'user:cat', how: 'bound' },
  ]);
  assert.doesNotMatch(await checkOf(db, 'conversation_room_access_how_check'), /operator/);
  await assert.rejects(
    db.query(
      `INSERT INTO conversation_room_access (channel_type, conversation_id, agent_id, principal, given_by, how, source)
       VALUES ('teams', 'room-2', $1, 'user:dan', 'user:root', 'operator', 'invitation')`,
      [ids.agentId],
    ),
    /conversation_room_access_how_check/,
  );

  const candidates = await db.query<{ id: string; decision_basis: string | null }>(
    'SELECT id, decision_basis FROM privacy_field_candidates',
  );
  const basis = new Map(candidates.rows.map((r) => [r.id, r.decision_basis]));
  assert.equal(basis.get(ids.overridden), 'admin_override');
  assert.equal(basis.get(ids.declared), 'plugin_declared');
  assert.equal([...basis.values()].filter((v) => v === null).length, 1, 'an undecided field stays undecided');
  assert.doesNotMatch(await checkOf(db, 'privacy_field_candidates_decision_basis_check'), /operator/);

  const triggers = await db.query<{ id: string; pause_reason: string }>('SELECT id, pause_reason FROM agent_triggers');
  assert.deepEqual(
    new Map(triggers.rows.map((r) => [r.id, r.pause_reason])),
    new Map([
      [ids.pausedByAdmin, 'admin'],
      [ids.pausedByBudget, 'budget'],
    ]),
  );
}

describe('core migration 0160 against operator-shaped data (pg)', { skip: !pgAvailable }, () => {
  const before = readdirSync(CORE_DIR)
    .filter((f) => f.endsWith('.sql') && f < FILE)
    .sort();
  const rename = readFileSync(join(CORE_DIR, FILE), 'utf8');

  it('renames the send log and rewrites the stored values, and a second run changes nothing', async () => {
    await inFreshSchema(async (db) => {
      for (const file of before) await db.query(readFileSync(join(CORE_DIR, file), 'utf8'));
      const ids = await seedOldShape(db);

      await db.query(rename);
      await assertNewShape(db, ids);
      await db.query(rename);
      await assertNewShape(db, ids);
    });
  });

  it('removes the empty table a second pass of 0140 leaves behind, as the schema CI runs it', async () => {
    await inFreshSchema(async (db) => {
      for (const file of before) await db.query(readFileSync(join(CORE_DIR, file), 'utf8'));
      const ids = await seedOldShape(db);
      await db.query(rename);

      await db.query(readFileSync(join(CORE_DIR, '0140_operator_direct_sends.sql'), 'utf8'));
      assert.equal(await relationExists(db, 'operator_direct_sends'), true, '0140 created it again, empty');
      await db.query(rename);
      await assertNewShape(db, ids);
    });
  });

  it('refuses to drop a re-created old table that holds rows', async () => {
    await inFreshSchema(async (db) => {
      for (const file of before) await db.query(readFileSync(join(CORE_DIR, file), 'utf8'));
      await db.query(rename);
      await db.query(readFileSync(join(CORE_DIR, '0140_operator_direct_sends.sql'), 'utf8'));
      await db.query(
        `INSERT INTO operator_direct_sends (plugin_id, agent_slug, channel_type, person_id, outcome, idempotency_key_hash, request_hash)
         VALUES ('@t/p', 'a', 'teams', $1, 'refused', 'k', 'r')`,
        [randomUUID()],
      );
      await assert.rejects(db.query(rename), /both hold rows/);
    });
  });

  it('does nothing on a database that never had the tables', async () => {
    await inFreshSchema(async (db) => {
      await db.query(rename);
      assert.equal(await relationExists(db, 'admin_direct_sends'), false);
    });
  });
});
