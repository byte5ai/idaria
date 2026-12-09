/**
 * ADR 0424 §9 — migrations 0147 (core, `agent_triggers.originator`) and
 * routines 0014 (`routines.originator`): the originator of an unattended run
 * is stored at creation and read back as the kernel wrote it; rows from
 * before the migrations read as "no originator".
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from '../_helpers/pgTestDb.js';
import { runRoutineMigrations } from '../../src/plugins/routines/migrator.js';
import { RoutineStore } from '../../src/plugins/routines/routineStore.js';
import { RoutineRunsStore } from '../../src/plugins/routines/routineRunsStore.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'runOriginators',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});
const MIGRATION_0147 = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations', '0147_agent_trigger_originator.sql');
const SCHEMA = `run_originators_${String(process.pid)}`;
const ACCOUNT = '5e4d3c2b-1a09-48f7-a6e5-d4c3b2a19087';

describe('originators of unattended runs (pg, 0147 + routines 0014)', { skip: !pgAvailable }, () => {
  let pool: Pool;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    await runRoutineMigrations(pool);
    await runRoutineMigrations(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('stores a routine originator and reads one written before the column as none', async () => {
    const store = new RoutineStore({ pool, log: () => undefined });
    const base = { tenant: 't', userId: 'u1', cron: '0 9 * * *', prompt: 'p', channel: 'teams', conversationRef: { id: 'c' } };
    const withOne = await store.create({ ...base, name: 'With', originator: { accountUserId: ACCOUNT, principal: 'user:a@example.com' } });
    const without = await store.create({ ...base, name: 'Without' });
    assert.deepEqual(withOne.originator, { accountUserId: ACCOUNT, principal: 'user:a@example.com' });
    assert.equal(without.originator, null);
  });

  it('keeps a run that delivered scoped data out of the conversation context (ADR-0279)', async () => {
    const store = new RoutineStore({ pool, log: () => undefined });
    const runs = new RoutineRunsStore({ pool, log: () => undefined });
    const routine = await store.create({
      tenant: 't', userId: 'u1', name: 'Absences', cron: '0 9 * * *', prompt: 'p', channel: 'teams',
      conversationRef: { id: 'c' }, agentSlug: 'hr', originScope: 'teams-19:hr',
    });
    const at = new Date();
    const base = { routineId: routine.id, tenant: 't', userId: 'u1', trigger: 'cron' as const, startedAt: at, finishedAt: at, status: 'ok' as const, prompt: 'p' };
    await runs.insert({ ...base, answer: 'open report' });
    await runs.insert({ ...base, answer: 'restricted report', accessScoped: true });
    const delivered = await store.recentDeliveriesForScope('teams-19:hr', 'hr', new Date(at.getTime() - 60_000), 10);
    assert.deepEqual(delivered.map((d) => d.content), ['open report']);
  });

  it('adds the trigger column idempotently', async () => {
    await pool.query('CREATE TABLE IF NOT EXISTS agent_triggers (id UUID PRIMARY KEY)');
    const sql = await readFile(MIGRATION_0147, 'utf8');
    await pool.query(sql);
    await pool.query(sql);
    const { rows } = await pool.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'agent_triggers' AND column_name = 'originator'`,
      [SCHEMA],
    );
    assert.deepEqual(rows, [{ data_type: 'jsonb' }]);
  });
});
