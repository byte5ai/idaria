import type { Queryable, RunInTransaction, Transaction } from '../../src/platform/transaction.js';

/**
 * A `RunInTransaction` for route tests whose stores are in-memory fakes
 * (ADR 0481). `capture` is called when the step begins and returns the
 * function that puts the fakes back as they were; it runs when the step
 * throws, so a test sees what a rollback leaves behind. `afterCommit` effects
 * run only when the step succeeds, as in `withTransaction`.
 *
 * The fakes ignore `tx.db`; touching it fails loudly, because a route that
 * reached for the client directly would bypass the fakes.
 */
export function inMemoryTransaction(capture: () => () => void = () => () => undefined): RunInTransaction {
  return async <T>(work: (tx: Transaction) => Promise<T>): Promise<T> => {
    const restore = capture();
    const effects: Array<() => void> = [];
    const db: Queryable = {
      query: (() => {
        throw new Error('inMemoryTransaction: the fakes take the Transaction, not its client');
      }) as unknown as Queryable['query'],
    };
    let result: T;
    try {
      result = await work({ db, afterCommit: (effect) => { effects.push(effect); } });
    } catch (err) {
      restore();
      throw err;
    }
    for (const effect of effects) effect();
    return result;
  };
}
