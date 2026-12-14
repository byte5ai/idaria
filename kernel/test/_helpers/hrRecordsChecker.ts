/**
 * ADR 0424 — a deterministic checker that reads HR records through `hrReader`,
 * as the kernel hands one to the fact check for readers who hold the HR scope.
 * Tests of HR checks use it in place of the kernel's scoped reader.
 */
import type { DeterministicChecker, OdooReader } from '@idaria/fact-check';

type Ctx = Parameters<DeterministicChecker['check']>[1];

export function withHrRecords(checker: DeterministicChecker, hrReader: OdooReader): DeterministicChecker {
  const add = (ctx?: Ctx): NonNullable<Ctx> => ({ ...(ctx ?? {}), hrReader });
  return {
    check: (claim: Parameters<DeterministicChecker['check']>[0], ctx?: Ctx) => checker.check(claim, add(ctx)),
    checkAll: (claims: Parameters<DeterministicChecker['checkAll']>[0], ctx?: Ctx) => checker.checkAll(claims, add(ctx)),
    checkRecordExists: (claim: Parameters<DeterministicChecker['checkRecordExists']>[0], ctx?: Ctx) =>
      checker.checkRecordExists(claim, add(ctx)),
    checkNameAgainstTurnRecords: (claim: Parameters<DeterministicChecker['checkNameAgainstTurnRecords']>[0], ctx?: Ctx) =>
      checker.checkNameAgainstTurnRecords(claim, add(ctx)),
  } as unknown as DeterministicChecker;
}
