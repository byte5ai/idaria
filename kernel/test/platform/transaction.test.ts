/**
 * `withTransaction` (ADR 0482, AUT-114): one client, BEGIN … COMMIT, rollback on
 * any error, effects only after the commit, and a client whose ROLLBACK failed
 * is destroyed instead of going back to the pool. A COMMIT without an answer is
 * settled by the transaction's id: committed, rolled back, or unknown.
 */

import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';

import type { PoolClient } from 'pg';

import {
  CommitOutcomeUnknownError,
  TransactionAbortedError,
  withTransaction,
  type TransactionPool,
} from '../../src/platform/transaction.js';

interface FakeClient {
  statements: string[];
  released: Array<Error | boolean | undefined>;
  failOn?: string;
  /** What Postgres reports for COMMIT; `ROLLBACK` after a failed statement. */
  commitCommand?: string;
  /** The id Postgres assigned to the transaction; absent: it wrote nothing. */
  xid?: string;
  /** What `txid_status` answers, one entry per question; `throw` fails the question. */
  statuses?: Array<string | null | 'throw'>;
}

const XID = 'SELECT txid_current_if_assigned()::text AS xid';
const STATUS = 'SELECT txid_status($1::bigint) AS status';

/** A pool of one client: a connect while it is checked out fails instead of waiting forever. */
function fakePool(client: FakeClient): TransactionPool & { connects: number } {
  let out = false;
  const pool = {
    connects: 0,
    connect: (): Promise<PoolClient> => {
      pool.connects += 1;
      if (out) return Promise.reject(new Error('the only client is still checked out'));
      out = true;
      return Promise.resolve({
        query: (text: string) => {
          client.statements.push(text);
          if (client.failOn === text) return Promise.reject(new Error(`${text} failed`));
          if (text === XID) return Promise.resolve({ rows: [{ xid: client.xid ?? null }], rowCount: 1, command: 'SELECT' });
          if (text === STATUS) {
            const status = client.statuses?.shift();
            if (status === 'throw') return Promise.reject(new Error('no connection'));
            return Promise.resolve({ rows: [{ status: status ?? null }], rowCount: 1, command: 'SELECT' });
          }
          const command = text === 'COMMIT' ? (client.commitCommand ?? 'COMMIT') : text.split(' ')[0];
          return Promise.resolve({ rows: [], rowCount: 0, command });
        },
        release: (err?: Error | boolean) => {
          out = false;
          client.released.push(err);
        },
      } as unknown as PoolClient);
    },
  };
  return pool as unknown as TransactionPool & { connects: number };
}

describe('withTransaction', () => {
  it('runs every statement on one client between BEGIN and COMMIT, then the effects', async () => {
    const client: FakeClient = { statements: [], released: [] };
    const pool = fakePool(client);
    const order: string[] = [];
    const result = await withTransaction(pool, async (tx) => {
      await tx.db.query('INSERT a');
      tx.afterCommit(() => { order.push('first effect'); });
      await tx.db.query('INSERT b');
      tx.afterCommit(() => { order.push(`second effect after ${String(client.statements.at(-1))}`); });
      return 42;
    });
    assert.equal(result, 42);
    assert.equal(pool.connects, 1);
    assert.deepEqual(client.statements, ['BEGIN', 'INSERT a', 'INSERT b', XID, 'COMMIT']);
    assert.deepEqual(order, ['first effect', 'second effect after COMMIT']);
    assert.deepEqual(client.released, [undefined], 'returned to the pool');
  });

  it('rolls back, skips the effects and rethrows the original error', async () => {
    const client: FakeClient = { statements: [], released: [] };
    let ran = false;
    await assert.rejects(
      withTransaction(fakePool(client), async (tx) => {
        await tx.db.query('INSERT a');
        tx.afterCommit(() => { ran = true; });
        throw new Error('audit insert blocked');
      }),
      /audit insert blocked/,
    );
    assert.deepEqual(client.statements, ['BEGIN', 'INSERT a', 'ROLLBACK']);
    assert.equal(ran, false);
    assert.deepEqual(client.released, [undefined]);
  });

  it('a COMMIT that fails on a step without a transaction id is a rollback: nothing was written', async () => {
    const client: FakeClient = { statements: [], released: [], failOn: 'COMMIT' };
    let ran = false;
    await assert.rejects(
      withTransaction(fakePool(client), async (tx) => {
        tx.afterCommit(() => { ran = true; });
        await tx.db.query('SELECT a');
      }),
      /COMMIT failed/,
    );
    assert.deepEqual(client.statements, ['BEGIN', 'SELECT a', XID, 'COMMIT', 'ROLLBACK']);
    assert.equal(ran, false);
  });

  it('an unanswered COMMIT that Postgres rolled back rethrows the original error', async () => {
    const client: FakeClient = { statements: [], released: [], failOn: 'COMMIT', xid: '77', statuses: ['aborted'] };
    let ran = false;
    await assert.rejects(
      withTransaction(fakePool(client), async (tx) => {
        tx.afterCommit(() => { ran = true; });
        await tx.db.query('INSERT a');
      }),
      (err: unknown) => err instanceof Error && !(err instanceof CommitOutcomeUnknownError) && /COMMIT failed/.test(err.message),
    );
    assert.equal(ran, false);
  });

  it('an unanswered COMMIT that Postgres did commit is a success and runs the effects', async () => {
    const client: FakeClient = {
      statements: [], released: [], failOn: 'COMMIT', xid: '77', statuses: ['in progress', 'committed'],
    };
    let ran = false;
    const result = await withTransaction(fakePool(client), async (tx) => {
      tx.afterCommit(() => { ran = true; });
      await tx.db.query('INSERT a');
      return 'stored';
    });
    assert.equal(result, 'stored');
    assert.equal(ran, true);
    assert.equal(client.statements.filter((s) => s === STATUS).length, 2, 'asked again while in progress');
  });

  it('an unanswered COMMIT whose outcome cannot be read is reported as unknown, never as a rollback', async () => {
    for (const statuses of [['throw'], [null]] as Array<Array<string | null | 'throw'>>) {
      const client: FakeClient = { statements: [], released: [], failOn: 'COMMIT', xid: '77', statuses };
      let ran = false;
      await assert.rejects(
        withTransaction(fakePool(client), async (tx) => {
          tx.afterCommit(() => { ran = true; });
          await tx.db.query('INSERT a');
        }),
        (err: unknown) => err instanceof CommitOutcomeUnknownError && /COMMIT failed/.test(err.message),
      );
      assert.equal(ran, false);
    }
  });

  it('an unknown outcome can be asked for again until the transaction has ended', async () => {
    const client: FakeClient = {
      statements: [], released: [], failOn: 'COMMIT', xid: '77', statuses: ['throw', 'throw', 'committed'],
    };
    const err = await withTransaction(fakePool(client), (tx) => tx.db.query('INSERT a')).then(
      () => undefined,
      (e: unknown) => e,
    );
    assert.ok(err instanceof CommitOutcomeUnknownError);
    assert.equal(await err.hasEnded(), false);
    assert.equal(await err.hasEnded(), true);
  });

  it('sends no COMMIT when the transaction id cannot be read', async () => {
    const client: FakeClient = { statements: [], released: [], failOn: XID };
    await assert.rejects(withTransaction(fakePool(client), (tx) => tx.db.query('INSERT a')), /txid_current_if_assigned/);
    assert.ok(!client.statements.includes('COMMIT'));
  });

  it('reports a COMMIT that Postgres turned into a ROLLBACK as a failure, and runs no effect', async () => {
    const client: FakeClient = { statements: [], released: [], commitCommand: 'ROLLBACK' };
    let ran = false;
    await assert.rejects(
      withTransaction(fakePool(client), async (tx) => {
        // A store that caught its own failed statement: the transaction is aborted.
        await tx.db.query('SELECT swallowed');
        tx.afterCommit(() => { ran = true; });
      }),
      TransactionAbortedError,
    );
    assert.equal(ran, false);
  });

  it('destroys the client when the ROLLBACK fails, and still reports the first error', async () => {
    const client: FakeClient = { statements: [], released: [], failOn: 'ROLLBACK' };
    await assert.rejects(
      withTransaction(fakePool(client), () => Promise.reject(new Error('the step failed'))),
      /the step failed/,
    );
    assert.equal(client.released.length, 1);
    assert.ok(client.released[0] instanceof Error, 'released with the error: the pool destroys it');
  });

  it('a failing effect does not undo the commit or stop the later effects', async () => {
    const client: FakeClient = { statements: [], released: [] };
    const ran: string[] = [];
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => { errors.push(args[0]); };
    try {
      await withTransaction(fakePool(client), async (tx) => {
        tx.afterCommit(() => { throw new Error('registry refused'); });
        tx.afterCommit(() => { ran.push('later'); });
        await Promise.resolve();
      });
    } finally {
      console.error = original;
    }
    assert.equal(client.statements.at(-1), 'COMMIT');
    assert.deepEqual(ran, ['later']);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /an effect after the commit failed: registry refused/);
  });
});
