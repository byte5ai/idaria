/**
 * The "below policy" mark (ADR 0396, auth migration 0004) against a real
 * Postgres: the migration on a `users` table that already holds rows, the
 * compare-and-set of `recordPasswordPolicyVerdict`, and the clearing by a
 * password change. Only a real server can show that the column in 0004 and
 * the one the store reads and writes agree, and that the mark is bound to
 * the stored hash.
 *
 * Runs in its own schema (search_path pinned per connection) and skips when
 * no test Postgres is configured.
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
  label: 'userStorePasswordBelowPolicy',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
  timeoutMs: 1_500,
});

const MIGRATIONS = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/auth/migrations');
const SCHEMA = `password_below_policy_${String(process.pid)}`;

async function sql(name: string): Promise<string> {
  return readFile(resolve(MIGRATIONS, name), 'utf8');
}

describe('users.password_below_policy_at (auth migration 0004) against real Postgres', { skip: !pgAvailable }, () => {
  let pool: Pool;
  let store: UserStore;
  let legacyId = '';

  before(async () => {
    const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
    await bootstrap.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
    await bootstrap.end();
    pool = new Pool({ connectionString: PG_URL, max: 4, options: `-c search_path=${SCHEMA}` });

    // The world before 0004: users with a session version and a row in it.
    await pool.query(await sql('0001_users.sql'));
    await pool.query(await sql('0003_users_session_version.sql'));
    const inserted = await pool.query<{ id: string }>(
      `INSERT INTO users (email, provider, provider_user_id, password_hash, display_name)
       VALUES ('legacy@example.com', 'local', 'legacy@example.com', 'hash-0', 'Legacy')
       RETURNING id`,
    );
    legacyId = inserted.rows[0]?.id ?? '';
    // Applied twice: the schema CI gate re-applies every migration.
    const migration = await sql('0004_users_password_below_policy.sql');
    await pool.query(migration);
    await pool.query(migration);
    store = new UserStore(pool);
  });

  after(async () => {
    await pool.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await pool.end();
  });

  it('an existing row starts unmarked', async () => {
    const user = await store.findById(legacyId);
    assert.equal(user?.passwordBelowPolicyAt, null);
  });

  it('marks once: only the call that sets the mark reports it', async () => {
    const verdict = { id: legacyId, passwordHash: 'hash-0', belowPolicy: true };
    const changes = await Promise.all([
      store.recordPasswordPolicyVerdict(verdict),
      store.recordPasswordPolicyVerdict(verdict),
      store.recordPasswordPolicyVerdict(verdict),
    ]);
    assert.deepEqual([...changes].sort(), ['marked', 'unchanged', 'unchanged']);
    const user = await store.findById(legacyId);
    assert.ok(user?.passwordBelowPolicyAt instanceof Date);
    // The list an admin sees carries the mark as well.
    const listed = (await store.list()).find((u) => u.id === legacyId);
    assert.ok(listed?.passwordBelowPolicyAt instanceof Date);
  });

  it('a verdict about another hash than the stored one changes nothing', async () => {
    assert.equal(
      await store.recordPasswordPolicyVerdict({
        id: legacyId,
        passwordHash: 'hash-of-an-older-password',
        belowPolicy: false,
      }),
      'unchanged',
    );
    assert.ok((await store.findById(legacyId))?.passwordBelowPolicyAt instanceof Date);
  });

  it('a sign-in the policy is content with clears the mark, once', async () => {
    const verdict = { id: legacyId, passwordHash: 'hash-0', belowPolicy: false };
    assert.equal(await store.recordPasswordPolicyVerdict(verdict), 'cleared');
    assert.equal(await store.recordPasswordPolicyVerdict(verdict), 'unchanged');
    assert.equal((await store.findById(legacyId))?.passwordBelowPolicyAt, null);
  });

  it('a password change clears the mark in the statement that stores the hash', async () => {
    await store.recordPasswordPolicyVerdict({ id: legacyId, passwordHash: 'hash-0', belowPolicy: true });
    const updated = await store.update(legacyId, { passwordHash: 'hash-1', revokeSessions: true });
    assert.equal(updated?.passwordBelowPolicyAt, null);
    assert.equal(updated?.sessionVersion, 1);
    // The verdict about the old password arrives late and must not stick.
    assert.equal(
      await store.recordPasswordPolicyVerdict({ id: legacyId, passwordHash: 'hash-0', belowPolicy: true }),
      'unchanged',
    );
    assert.equal((await store.findById(legacyId))?.passwordBelowPolicyAt, null);
  });

  it('renaming an account leaves the mark alone', async () => {
    await store.recordPasswordPolicyVerdict({ id: legacyId, passwordHash: 'hash-1', belowPolicy: true });
    const renamed = await store.update(legacyId, { displayName: 'Renamed' });
    assert.ok(renamed?.passwordBelowPolicyAt instanceof Date);
  });
});
