/**
 * #2383 / ADR-0394 — migration 0136 against a real database: the two
 * `agent_id` columns, their CHECK, and the backfill of pending asks from
 * their delivery row.
 *
 * The referenced tables are reduced to the columns the migrations touch.
 * Skips cleanly when no test database is configured (#572).
 */
import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { applyChatRename } from './_helpers/chatRenamedSql.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'credentialGrantAgentBindingMigration',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL', 'DATABASE_URL'],
  timeoutMs: 1_500,
});

const SCHEMA = 'test_credential_grant_agent_binding';
const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');

const STUBS = `
CREATE TABLE agents (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), slug TEXT NOT NULL);
CREATE TABLE credentials (id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name TEXT NOT NULL, revoked_at TIMESTAMPTZ);
CREATE TABLE credential_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id UUID NOT NULL REFERENCES credentials(id) ON DELETE CASCADE
);
CREATE TABLE credential_asks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  credential_id UUID NOT NULL REFERENCES credentials(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  ask_expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '1 day',
  grant_id UUID REFERENCES credential_grants(id)
);
`;

describe('credential grant agent binding (pg, migration 0136)', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let migration: string;
  const id = async (sql: string, params: unknown[] = []): Promise<string> =>
    (await pool.query<{ id: string }>(sql, params)).rows[0]!.id;
  const agentOf = async (table: 'credential_asks' | 'credential_grants', rowId: string): Promise<string | null> =>
    (await pool.query<{ agent_id: string | null }>(`SELECT agent_id FROM ${table} WHERE id = $1`, [rowId])).rows[0]!.agent_id;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
    await pool.query(STUBS);
    // 0125 brings `credential_ask_deliveries`, where a pending ask's agent is.
    await pool.query(await readFile(resolve(MIGRATIONS, '0125_agent_credential_grants.sql'), 'utf8'));
    // The rows below are written with today's column name (core 0161).
    await applyChatRename(pool);
    migration = await readFile(resolve(MIGRATIONS, '0136_credential_grant_agent_binding.sql'), 'utf8');
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('gives a pending ask its agent from the delivery row and leaves everything else unbound; a second run changes nothing', async () => {
    const agent = await id(`INSERT INTO agents (slug) VALUES ('clara') RETURNING id`);
    const cred = await id(`INSERT INTO credentials (name) VALUES ('otto-token') RETURNING id`);
    const grantBefore = await id(`INSERT INTO credential_grants (credential_id) VALUES ($1) RETURNING id`, [cred]);
    const ask = (status: string): Promise<string> =>
      id(`INSERT INTO credential_asks (credential_id, status) VALUES ($1, $2) RETURNING id`, [cred, status]);
    const pendingWithDelivery = await ask('pending');
    const pendingWithout = await ask('pending');
    const approvedWithDelivery = await ask('approved');
    for (const askId of [pendingWithDelivery, approvedWithDelivery]) {
      await pool.query(
        `INSERT INTO credential_ask_deliveries (ask_id, agent_id, channel, chat_ref) VALUES ($1, $2, 'web', '{}'::jsonb)`,
        [askId, agent],
      );
    }

    await pool.query(migration);
    const read = async (): Promise<Array<string | null>> => [
      await agentOf('credential_asks', pendingWithDelivery),
      await agentOf('credential_asks', pendingWithout),
      await agentOf('credential_asks', approvedWithDelivery),
      await agentOf('credential_grants', grantBefore),
    ];
    const afterFirst = await read();
    assert.deepEqual(afterFirst, [agent, null, null, null]);

    // Idempotent: the CI schema job applies everything twice.
    await pool.query(migration);
    assert.deepEqual(await read(), afterFirst);
  });

  it('refuses a blank binding: it would read as bound and match no agent', async () => {
    const cred = await id(`INSERT INTO credentials (name) VALUES ('blank') RETURNING id`);
    for (const blank of ['', '   ']) {
      await assert.rejects(() => pool.query(`INSERT INTO credential_grants (credential_id, agent_id) VALUES ($1, $2)`, [cred, blank]));
      await assert.rejects(() => pool.query(`INSERT INTO credential_asks (credential_id, agent_id) VALUES ($1, $2)`, [cred, blank]));
    }
  });
});
