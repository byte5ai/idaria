import type { Request } from 'express';

import { auditActorFromRequest, type AuditEntryInput } from '../auth/adminAuditLog.js';
import type { Transaction } from '../platform/transaction.js';
import type { ConductorRouterDeps } from './routes.js';

/**
 * Record a governance change inside its step (ADR 0482): the audit row commits
 * with the change, and a failed write rolls the whole step back. `tx` absent
 * (a host without a transaction runner) writes on its own, and a failure still
 * fails the request rather than being swallowed.
 */
export async function recordGovernanceAuditInStep(
  deps: Pick<ConductorRouterDeps, 'auditGovernanceChange'>,
  req: Request,
  change: Omit<AuditEntryInput, 'actor'>,
  tx: Transaction | undefined,
): Promise<void> {
  await deps.auditGovernanceChange?.({ ...change, actor: auditActorFromRequest(req) }, tx);
}

/** One business step of a Conductor admin route: in a transaction when one is wired. */
export function runConductorStep<T>(
  deps: Pick<ConductorRouterDeps, 'transaction'>,
  work: (tx: Transaction | undefined) => Promise<T>,
): Promise<T> {
  return deps.transaction ? deps.transaction((tx) => work(tx)) : work(undefined);
}
