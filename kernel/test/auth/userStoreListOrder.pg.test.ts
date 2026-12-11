/**
 * `UserStore.list` pages through accounts with LIMIT/OFFSET; two rows with the
 * same `created_at` (a bulk import, one transaction) must keep one order, or a
 * page boundary between them shows one account twice and skips the other (#2712).
 *
 * Runs in its own schema and skips cleanly when no test Postgres is configured.
 */

import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { Pool } from 'pg';

import { probePgTest } from '../_helpers/pgTestDb.js';
import { UserStore } from '../../src/auth/userStore.js';

const { url: PG_URL, reachable: pgAvailable } = await probePgTest({
  label: 'userStoreListOrder',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/auth/migrations');
const SCHEMA = `user_list_order_${String(process.pid)}`;
const SAME_INSTANT = '2026-01-01T00:00:00Z';
const IDS = [
  '00000000-0000-0000-0000-000000000003',
  '00000000-0000-0000-0000-000000000001',
  '00000000-0000-0000-0000-000000000002',
];

describe('UserStore.list order against real Postgres', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: UserStore;

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA}` });
    await pool.query(await readFile(resolve(MIGRATIONS, '0001_users.sql'), 'utf8'));
    for (const [i, id] of IDS.entries()) {
      await pool.query(
        `INSERT INTO users (id, email, provider, provider_user_id, password_hash, display_name, created_at)
         VALUES ($1, $2, 'local', $2, 'hash', 'U', $3)`,
        [id, `u${String(i)}@example.com`, SAME_INSTANT],
      );
    }
    store = new UserStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('breaks a created_at tie by id, so pages never repeat or skip an account', async () => {
    const sorted = [...IDS].sort();
    const all = await store.list();
    assert.deepEqual(all.map((u) => u.id), sorted);

    const paged = [
      ...(await store.list({ limit: 1, offset: 0 })),
      ...(await store.list({ limit: 1, offset: 1 })),
      ...(await store.list({ limit: 1, offset: 2 })),
    ];
    assert.deepEqual(paged.map((u) => u.id), sorted);
  });
});
