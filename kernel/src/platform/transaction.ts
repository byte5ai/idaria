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
 *
 * A COMMIT that gets no answer (the connection dropped) says nothing about
 * what Postgres did. The step's transaction id is read before the COMMIT and
 * asked for on a second connection: a committed step counts as a success and
 * runs its effects, an aborted one rethrows the original error, and one that
 * cannot be settled throws `CommitOutcomeUnknownError`, so a caller never
 * mistakes it for a rollback.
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
    // `undefined`: not read; `null`: the step wrote nothing.
    let xid: string | null | undefined;
    let commitUnanswered = false;
    try {
      result = await work({
        db: client,
        afterCommit: (effect) => {
          effects.push(effect);
        },
      });
      xid = await assignedTransactionId(client);
      // Postgres answers COMMIT on an aborted transaction with a ROLLBACK
      // instead of an error: a statement that failed inside `work` and was
      // caught there would otherwise turn into a silent rollback reported as
      // success.
      commitUnanswered = true;
      const committed = await client.query('COMMIT');
      commitUnanswered = false;
      if (committed.command === 'ROLLBACK') {
        throw new TransactionAbortedError();
      }
    } catch (err) {
      await client.query('ROLLBACK').catch((rollbackErr: unknown) => {
        broken = rollbackErr instanceof Error ? rollbackErr : new Error(String(rollbackErr));
      });
      // A step without a transaction id wrote nothing, whatever COMMIT did.
      if (!commitUnanswered || xid === null) throw err;
      const outcome = xid === undefined ? 'unknown' : await settleCommit(pool, xid);
      if (outcome === 'aborted') throw err;
      if (outcome === 'unknown') throw new CommitOutcomeUnknownError(err);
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
  return result!;
}

/** How often and how long apart a transaction still in progress is asked for again. */
const SETTLE_ATTEMPTS = 20;
const SETTLE_INTERVAL_MS = 100;

/**
 * The transaction id of the open transaction, `null` when it has none (it
 * wrote nothing), `undefined` when it cannot be read: an aborted transaction
 * refuses the statement, and the COMMIT that follows reports that itself.
 */
async function assignedTransactionId(client: Queryable): Promise<string | null | undefined> {
  try {
    const res = await client.query<{ xid: string | null }>('SELECT txid_current_if_assigned()::text AS xid');
    const row = res?.rows?.[0];
    return row === undefined ? undefined : row.xid;
  } catch {
    return undefined;
  }
}

/** Ask Postgres, on another connection, how the transaction `xid` ended. */
async function settleCommit(pool: TransactionPool, xid: string): Promise<'committed' | 'aborted' | 'unknown'> {
  for (let attempt = 0; attempt < SETTLE_ATTEMPTS; attempt++) {
    let status: string | null | undefined;
    try {
      const client = await pool.connect();
      try {
        const res = await client.query<{ status: string | null }>('SELECT txid_status($1::bigint) AS status', [xid]);
        status = res?.rows?.[0]?.status;
      } finally {
        client.release();
      }
    } catch {
      return 'unknown';
    }
    if (status === 'committed' || status === 'aborted') return status;
    if (status !== 'in progress') return 'unknown';
    await new Promise((resolve) => setTimeout(resolve, SETTLE_INTERVAL_MS));
  }
  return 'unknown';
}

/**
 * The step's COMMIT got no answer and Postgres could not be asked how the
 * transaction ended: its rows may or may not be there. A caller that staged
 * something outside Postgres for the step (a secret, a file) keeps it, and one
 * that mirrors the rows in memory reloads them, instead of treating this as a
 * rollback.
 */
export class CommitOutcomeUnknownError extends Error {
  constructor(cause: unknown) {
    super(
      `the commit was not confirmed and its outcome could not be read: ${cause instanceof Error ? cause.message : String(cause)}`,
      { cause },
    );
    this.name = 'CommitOutcomeUnknownError';
  }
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
