import type { Pool, PoolClient } from 'pg';

/**
 * One business step, all or nothing (ADR 0482, AUT-114).
 *
 * A request that changes several rows (the change and its audit row
 * included) runs them in one transaction on one checked-out client: either
 * every row commits or none does. Effects outside Postgres (an in-memory
 * registry, a cache, a listener) are registered with `afterCommit` and run
 * only once the commit went through; a rolled-back step leaves them untouched.
 *
 * Explicit on purpose: a store joins the step only when it is handed the
 * `Transaction`. Nothing patches the shared pool, so plugin code on the same
 * pool never ends up inside a kernel transaction, and a store that opens its
 * own connection cannot wait on a row lock its own step holds.
 *
 * BEGIN … COMMIT on one client is transaction-scoped state, which is what
 * the transaction-mode pooler keeps together (ADR 0034).
 */

/** What a store needs to run its statements: the pool or a transaction's client. */
export type Queryable = Pick<PoolClient, 'query'>;

/** An open transaction, handed to every store that takes part in the step. */
export interface Transaction {
  /** The transaction's client: every statement of the step runs on it. */
  readonly db: Queryable;
  /**
   * Run `effect` after the commit, in registration order. Skipped when the
   * step rolls back. A failing effect is logged and does not undo the commit,
   * which has already happened; the remaining effects still run.
   */
  afterCommit(effect: () => void): void;
}

/** Runs `work` as one transaction and returns its result. */
export type RunInTransaction = <T>(work: (tx: Transaction) => Promise<T>) => Promise<T>;

/** The connection source of a transaction: the kernel's shared pool. */
export type TransactionPool = Pick<Pool, 'connect'>;

/**
 * Run `work` in one transaction on a client from `pool`.
 *
 * Commits when `work` resolves, rolls back when it throws and rethrows the
 * original error. A failed ROLLBACK leaves the connection in an unknown state,
 * so the client is destroyed instead of returned to the pool. External calls
 * (HTTP, vault, docker, a model) do not belong inside `work`: they would hold
 * the connection, and the rollback cannot undo them.
 */
export async function withTransaction<T>(
  pool: TransactionPool,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const effects: Array<() => void> = [];
  let broken: Error | undefined;
  let result: T;
  try {
    await client.query('BEGIN');
    try {
      result = await work({
        db: client,
        afterCommit: (effect) => {
          effects.push(effect);
        },
      });
      // Postgres answers COMMIT on an aborted transaction with a ROLLBACK
      // instead of an error: a statement that failed inside `work` and was
      // caught there would otherwise turn into a silent rollback reported as
      // success.
      const committed = await client.query('COMMIT');
      if (committed.command === 'ROLLBACK') {
        throw new TransactionAbortedError();
      }
    } catch (err) {
      await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
        broken = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
      });
      throw err;
    }
  } finally {
    client.release(broken);
  }
  for (const effect of effects) {
    try {
      effect();
    } catch (err) {
      console.error(
        `[transaction] an effect after the commit failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return result;
}

/**
 * The step's COMMIT rolled back: a statement inside it had failed and its
 * error was caught before it reached `withTransaction`. Nothing was written.
 */
export class TransactionAbortedError extends Error {
  constructor() {
    super('the transaction was aborted by an earlier failed statement; nothing was committed');
    this.name = 'TransactionAbortedError';
  }
}

/** `withTransaction` bound to one pool, for a router's dependencies. */
export function transactionRunner(pool: TransactionPool): RunInTransaction {
  return (work) => withTransaction(pool, work);
}
