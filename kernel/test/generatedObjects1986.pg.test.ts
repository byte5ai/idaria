/**
 * #1986 (ADR-0187) — the Postgres side of the generated-object registry
 * (migration 0119), against a real Postgres (`GRAPH_PG_TEST_URL`; skipped
 * without one): records per (key, producer, person, chat), refcounted release.
 */
import { strict as assert } from 'node:assert';
import { dirname, resolve } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { applyCoreMigrations } from '@idaria/orchestrator';
import { Pool } from 'pg';

import {
  createGeneratedObjectsRegistry,
  PostgresGeneratedObjectStore,
  type GeneratedObjectTurn,
} from '../src/services/generatedObjects.js';
import { lockAccountUploads, WEB_CHAT_UPLOAD_PRODUCER } from '../src/routes/chatUploads.js';
import { withTransaction } from '../src/platform/transaction.js';
import { probePgTest } from './_helpers/pgTestDb.js';

const { url: PG_URL, reachable: pgUp } = await probePgTest({
  label: 'generatedObjects1986',
  vars: ['GRAPH_PG_TEST_URL', 'MEMORY_PG_TEST_URL'],
});
const MIGRATIONS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
// A schema of its own, built by the real runner and its ledger. Applying
// migration files by hand into the shared schema left `generated_objects`
// ahead of the shared ledger, so the next suite's runner re-applied 0119 onto
// the renamed column (ADR-0362) and failed for every later suite.
const SCHEMA = `gen_obj_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
let pool: Pool | undefined;

before(async () => {
  if (!pgUp) return;
  const bootstrap = new Pool({ connectionString: PG_URL, max: 1 });
  await bootstrap.query(`CREATE SCHEMA ${SCHEMA}`);
  await bootstrap.end();
  pool = new Pool({ connectionString: PG_URL, max: 2, options: `-c search_path=${SCHEMA},public` });
  await applyCoreMigrations(pool, () => undefined, MIGRATIONS_DIR);
});

after(async () => {
  await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
  await pool?.end();
});

describe('#1986 · PostgresGeneratedObjectStore (real PG)', () => {
  it('records, counts and releases by chat, person and all', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresGeneratedObjectStore(pool);
    let turn: GeneratedObjectTurn | undefined;
    const registry = createGeneratedObjectsRegistry({ store: () => store, currentTurn: () => turn, log: () => {} });
    const deleted: string[] = [];
    registry.registerDeleter('office', (key) => {
      deleted.push(key);
      return Promise.resolve();
    });
    const as = async (tt: GeneratedObjectTurn | undefined, key: string): Promise<void> => {
      turn = tt;
      await registry.record('office', key);
    };
    await as({ ownerIdariaUserId: 'bea', scope: 'c1' }, 'k/shared');
    await as({ ownerIdariaUserId: 'bea', scope: 'c1' }, 'k/shared'); // same record twice: one row
    await as({ ownerIdariaUserId: 'ali', scope: 'c2' }, 'k/shared');
    await as({ ownerIdariaUserId: 'bea', scope: 'c1' }, 'k/bea');
    await as(undefined, 'k/nobody');

    const rows = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM generated_objects');
    assert.equal(rows.rows[0]?.n, '4');
    assert.deepEqual(await registry.count({ scope: 'c1' }), { objects: 1, shared: 1 });

    assert.deepEqual(await registry.release({ scope: 'c1', ownerIdariaUserId: 'bea' }), {
      deleted: 1,
      unreferenced: 1,
      pending: 0,
    });
    assert.deepEqual(deleted, ['k/bea']);
    assert.deepEqual(await registry.release({ ownerIdariaUserId: 'ali' }), { deleted: 1, unreferenced: 0, pending: 0 });
    assert.deepEqual(await registry.release({ all: true }), { deleted: 1, unreferenced: 0, pending: 0 });
    assert.deepEqual(deleted.sort(), ['k/bea', 'k/nobody', 'k/shared']);
    const left = await pool.query<{ n: string }>('SELECT count(*)::text AS n FROM generated_objects');
    assert.equal(left.rows[0]?.n, '0');
  });

  it('marks the rows it cannot delete and retries them once the producer can delete again', async (t) => {
    if (!pool) return t.skip('no test database');
    const store = new PostgresGeneratedObjectStore(pool);
    let turn: GeneratedObjectTurn | undefined;
    const registry = createGeneratedObjectsRegistry({ store: () => store, currentTurn: () => turn, log: () => {} });
    const as = async (tt: GeneratedObjectTurn, key: string): Promise<void> => {
      turn = tt;
      await registry.record('diagrams', key);
      turn = undefined;
    };
    await as({ ownerIdariaUserId: 'bea', scope: 'r1' }, 'r/same');
    await as({ ownerIdariaUserId: 'ali', scope: 'r2' }, 'r/same');
    await as({ ownerIdariaUserId: 'ali', scope: 'r3' }, 'r/again');

    // No deleter: the rows stay, marked, and are hidden from the live rows.
    assert.deepEqual(await registry.release({ scope: 'r1' }), { deleted: 0, unreferenced: 1, pending: 0 });
    assert.deepEqual(await registry.release({ scope: 'r2' }), { deleted: 0, unreferenced: 0, pending: 1 });
    assert.deepEqual(await registry.release({ scope: 'r3' }), { deleted: 0, unreferenced: 0, pending: 1 });
    assert.deepEqual(await registry.rows({ scope: 'r2' }), []);
    assert.deepEqual(
      (await store.select({ released: true, producer: 'diagrams' })).map((r) => r.scope).sort(),
      ['r2', 'r3'],
    );
    // Writing the same row again clears its mark.
    await as({ ownerIdariaUserId: 'ali', scope: 'r3' }, 'r/again');
    assert.equal((await registry.rows({ scope: 'r3' })).length, 1);

    const deleted: string[] = [];
    registry.registerDeleter('diagrams', (key) => {
      deleted.push(key);
      return Promise.resolve();
    });
    await registry.retryReleased('diagrams');
    assert.deepEqual(deleted, ['r/same']);
    const left = await pool.query<{ storage_key: string; released: boolean }>(
      `SELECT storage_key, released_at IS NOT NULL AS released FROM generated_objects WHERE producer = 'diagrams'`,
    );
    assert.deepEqual(left.rows, [{ storage_key: 'r/again', released: false }]);
  });
});

describe('ADR-0333 · the account upload lock (real PG)', () => {
  it('a second step of the account waits for the first and counts its row', async (t) => {
    if (!pool) return t.skip('no test database');
    const db = pool;
    const store = new PostgresGeneratedObjectStore(db);
    const owner = 'u-lock';
    let releaseFirst: () => void = () => undefined;
    const firstHolds = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let firstLocked: () => void = () => undefined;
    const locked = new Promise<void>((resolve) => {
      firstLocked = resolve;
    });
    const first = withTransaction(db, async (tx) => {
      await lockAccountUploads(tx.db, owner);
      firstLocked();
      await firstHolds;
      await store.insert({ storageKey: 'k1', producer: WEB_CHAT_UPLOAD_PRODUCER, ownerIdariaUserId: owner, scope: 'c' }, tx);
    });
    await locked;
    let secondCount: number | undefined;
    const second = withTransaction(db, async (tx) => {
      await lockAccountUploads(tx.db, owner);
      secondCount = (await store.select({ ownerIdariaUserId: owner }, tx)).length;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(secondCount, undefined, 'the second step waits for the lock');
    releaseFirst();
    await Promise.all([first, second]);
    assert.equal(secondCount, 1);
  });
});
