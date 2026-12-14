import type { PoolClient } from 'pg';

/**
 * The kernel's step transaction as the registry stores see it (ADR 0482).
 *
 * Structurally the same as the kernel's `Transaction`
 * (`kernel/src/platform/transaction.ts`), which this package cannot import:
 * the kernel hands its transaction in, and a store method that takes one runs
 * its statements on `db` and defers its in-memory effects to `afterCommit`.
 */
export interface StepTransaction {
  readonly db: Pick<PoolClient, 'query'>;
  afterCommit(effect: () => void): void;
}
