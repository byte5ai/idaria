import type { RunInTransaction, Transaction } from './transaction.js';

/**
 * Run one business step (ADR 0482, AUT-114) in a transaction when the router
 * has one, and as before when it has none.
 *
 * A router without a database gets no `RunInTransaction`; its stores are then
 * the null or in-memory ones, and `work` runs with `tx` undefined: every store
 * call behaves as it did before ADR 0482. Effects that must wait for the
 * commit belong after this call returns, which covers both cases.
 */
export function runStep<T>(
  run: RunInTransaction | undefined,
  work: (tx: Transaction | undefined) => Promise<T>,
): Promise<T> {
  return run ? run((tx) => work(tx)) : work(undefined);
}
