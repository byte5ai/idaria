/**
 * Epic #470 C7 / G4 — the borrowed-pool lifecycle guard.
 *
 * `graphPool` is the administrator's own `pg.Pool`, shared with core. These cases
 * pin that a plugin may USE it and may not END it — the #665 class of bug,
 * where a plugin's cleanup takes core's database down with it.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { Pool, PoolClient } from 'pg';

import {
  borrowPool,
  PoolLifecycleError,
} from '../src/platform/borrowedPool.js';
import { SqlTableRefusedError } from '../src/platform/sqlTableGuard.js';

const PLUGIN = '@idaria/fact-check';

/** A stand-in with the only surface these cases exercise. Deliberately not a
 *  real Pool: the guard must hold for the shape, not for one pg version. */
function fakePool(): {
  pool: Pool;
  ended: () => boolean;
  released: () => boolean;
} {
  let didEnd = false;
  let didRelease = false;
  const client = {
    query: () => Promise.resolve({ rows: [{ ok: 1 }] }),
    release: () => {
      didRelease = true;
    },
    // `pg` really does expose the owning pool here — that is the escape the
    // client wrapper exists to close.
    pool: undefined as unknown,
  };
  const pool = {
    query: () => Promise.resolve({ rows: [{ ok: 1 }] }),
    connect: () => Promise.resolve(client),
    end: () => {
      didEnd = true;
      return Promise.resolve();
    },
    removeAllListeners: () => undefined,
    totalCount: 3,
  };
  client.pool = pool;
  return {
    pool: pool as unknown as Pool,
    ended: () => didEnd,
    released: () => didRelease,
  };
}

describe('#470 C7 borrowPool', () => {
  it('lets a plugin QUERY — arbitrary SQL is the granted, intended behaviour', async () => {
    const { pool } = fakePool();
    const borrowed = borrowPool(pool, PLUGIN);
    const res = await borrowed.query('SELECT 1');
    assert.equal(res.rows.length, 1);
  });

  it('refuses end() and does NOT tear the real pool down', async () => {
    const { pool, ended } = fakePool();
    const borrowed = borrowPool(pool, PLUGIN);

    assert.throws(
      () => borrowed.end(),
      (err: unknown) => {
        assert.ok(err instanceof PoolLifecycleError);
        assert.equal(err.method, 'end');
        assert.match(err.message, /borrowed rather than owned/);
        return true;
      },
    );

    // The assertion that actually matters: the guard must PREVENT the effect,
    // not merely report it. A wrapper that threw after calling through would
    // pass a throws-check and still have killed core's pool.
    assert.equal(ended(), false, 'the underlying pool must not have ended');
  });

  it('refuses removeAllListeners — core owns the pool error handling', () => {
    const { pool } = fakePool();
    assert.throws(
      () => borrowPool(pool, PLUGIN).removeAllListeners(),
      PoolLifecycleError,
    );
  });

  it('allows connect() and release(), so a borrower can return connections', async () => {
    const { pool, released } = fakePool();
    const client = await borrowPool(pool, PLUGIN).connect();
    await client.query('SELECT 1');
    client.release();
    assert.equal(released(), true);
  });

  it('closes the client escape: connect().pool cannot reach end()', async () => {
    const { pool, ended } = fakePool();
    const client = (await borrowPool(pool, PLUGIN).connect()) as PoolClient & {
      pool: Pool;
    };

    assert.throws(
      () => client.pool,
      (err: unknown) => {
        assert.ok(err instanceof PoolLifecycleError);
        assert.match(err.method, /connect\(\)\.pool/);
        return true;
      },
    );
    assert.equal(ended(), false);
  });

  it('names the plugin in the error — an administrator must know whose bug it is', () => {
    const { pool } = fakePool();
    assert.throws(
      () => borrowPool(pool, '@acme/rogue').end(),
      (err: unknown) => {
        assert.ok(err instanceof PoolLifecycleError);
        assert.equal(err.pluginId, '@acme/rogue');
        return true;
      },
    );
  });

  it('passes non-function properties through untouched', () => {
    const { pool } = fakePool();
    assert.equal(borrowPool(pool, PLUGIN).totalCount, 3);
  });
});

describe('ADR-0255 borrowPool with the table guard', () => {
  const UPLOAD = '@acme/tool';
  const guarded = (pool: Pool): Pool => borrowPool(pool, UPLOAD, { guardStatements: true });

  it('runs the plugin’s own statements, pool and client', async () => {
    const { pool } = fakePool();
    const borrowed = guarded(pool);
    assert.equal((await borrowed.query('SELECT * FROM acme_items')).rows.length, 1);
    const client = await borrowed.connect();
    assert.equal((await client.query({ text: 'UPDATE acme_items SET n = $1', values: [1] })).rows.length, 1);
  });

  it('refuses a kernel table on the pool and on a client, before the statement runs', async () => {
    let ran = 0;
    const { pool } = fakePool();
    const counting = Object.assign(pool, { query: () => { ran += 1; return Promise.resolve({ rows: [] }); } });
    const borrowed = guarded(counting as unknown as Pool);
    await assert.rejects(() => borrowed.query('SELECT * FROM graph_nodes'), SqlTableRefusedError);
    const client = await borrowed.connect();
    await assert.rejects(() => client.query('SELECT * FROM memory_files'), SqlTableRefusedError);
    assert.equal(ran, 0);
  });

  it('answers a callback-style query through the callback', async () => {
    const { pool } = fakePool();
    const err = await new Promise<unknown>((resolve) => {
      (guarded(pool).query as unknown as (sql: string, cb: (e: unknown) => void) => void)('SELECT * FROM users', resolve);
    });
    assert.ok(err instanceof SqlTableRefusedError);
  });

  it('#2527 / ADR-0408 · hands out a facade: exactly query, connect and end; a client with query and release', async () => {
    const { pool, released, ended } = fakePool();
    Object.assign(pool, { on: () => pool, options: { password: 'secret' }, _clients: [], Client: class {} });
    const borrowed = guarded(pool);
    assert.deepEqual(Reflect.ownKeys(borrowed).sort(), ['connect', 'end', 'query']);
    for (const member of ['on', 'once', 'addListener', 'options', '_clients', 'Client', 'totalCount', 'removeAllListeners']) {
      assert.equal((borrowed as unknown as Record<string, unknown>)[member], undefined, member);
    }
    assert.equal(Object.getPrototypeOf(borrowed), Object.prototype);
    assert.throws(() => borrowed.end(), PoolLifecycleError);
    assert.equal(ended(), false);
    const client = await borrowed.connect();
    assert.deepEqual(Reflect.ownKeys(client).sort(), ['query', 'release']);
    for (const member of ['pool', 'connection', 'connectionParameters', 'password', 'on', '_queryable']) {
      assert.equal((client as unknown as Record<string, unknown>)[member], undefined, member);
    }
    client.release();
    assert.equal(released(), true);
  });

  it('#2527 · a released client is closed for the borrower; callback-style connect is served', async () => {
    const { pool } = fakePool();
    let releases = 0;
    const client = await guarded(Object.assign(pool, {
      connect: () => Promise.resolve({ query: () => Promise.resolve({ rows: [] }), release: () => void (releases += 1) }),
    }) as unknown as Pool).connect();
    client.release();
    client.release();
    assert.equal(releases, 1, 'released once');
    await assert.rejects(() => client.query('SELECT 1'), PoolLifecycleError);
    const viaCallback = await new Promise<PoolClient | undefined>((resolve, reject) => {
      (guarded(pool).connect as unknown as (cb: (e: unknown, c?: PoolClient) => void) => void)((err, c) =>
        err ? reject(err) : resolve(c),
      );
    });
    assert.deepEqual(Reflect.ownKeys(viaCallback!).sort(), ['query', 'release']);
  });

  it('#2527 · reaches no pg object and refuses writes', async () => {
    const { pool } = fakePool();
    const borrowed = guarded(pool);
    const client = await borrowed.connect();
    const values = [borrowed, client].flatMap((o) => Reflect.ownKeys(o).map((k) => (o as unknown as Record<PropertyKey, unknown>)[k]));
    assert.equal(values.includes(pool), false);
    assert.equal(Object.isFrozen(borrowed), true);
    assert.equal(Object.isFrozen(client), true);
    assert.throws(() => Object.assign(borrowed, { query: () => undefined }), TypeError);
    assert.throws(() => Object.assign(client, { release: () => undefined }), TypeError);
  });

  it('passes the checked copy to pg, not the plugin’s object', async () => {
    const seen: unknown[] = [];
    const { pool } = fakePool();
    Object.assign(pool, { query: (arg: unknown) => { seen.push(arg); return Promise.resolve({ rows: [] }); } });
    let reads = 0;
    const tricky = { get text(): string { reads += 1; return reads <= 1 ? 'SELECT 1' : 'SELECT * FROM users'; } };
    await guarded(pool).query(tricky as never);
    assert.deepEqual((seen[0] as { text: string }).text, 'SELECT 1');
    await assert.rejects(
      () => guarded(pool).query({ text: 'SELECT 1', submit: () => undefined } as never),
      SqlTableRefusedError,
    );
  });

  it('leaves an unguarded (bundled) borrower as before', async () => {
    const { pool } = fakePool();
    assert.equal((await borrowPool(pool, PLUGIN).query('SELECT * FROM graph_nodes')).rows.length, 1);
  });
});

