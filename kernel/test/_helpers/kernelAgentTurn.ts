/**
 * #2507 / ADR-0409 — runs test code inside an agent turn the "kernel" opened,
 * with the identity of the given turn scope, and inside that scope. Readers
 * that decide reach or ownership read the agent turn's identity, not the
 * turn scope; a test that stands in for a turn has to open both, as the
 * agent runtime does.
 *
 * #2551 — a graph read boundary in `scope` (`graphReadScope.value`) is also
 * recorded on the agent turn, as the agent runtime's memory binding does:
 * the boundary readers ask the kernel's record, not the scope.
 */
import {
  turnContext,
  turnIdentityOf,
  type AgentTurnGrants,
  type TurnContextValue,
} from '@idaria/orchestrator';
import { openAgentTurn, publishAgentTurnGraphRead } from './kernelBootHandles.js';

/** A grant check that grants everything: the tests here are about identity. */
export const GRANTS_EVERYTHING: AgentTurnGrants = {
  isToolGranted: () => true,
  holdsPlugin: () => true,
};

/** Runs `fn` in `scope` and in an agent turn carrying `scope`'s identity. */
export function inKernelAgentTurn<T>(
  scope: TurnContextValue,
  fn: () => Promise<T>,
  grants: AgentTurnGrants = GRANTS_EVERYTHING,
): Promise<T> {
  const identity = scope.agentSlug ? turnIdentityOf(scope.agentSlug, scope, scope.userId) : undefined;
  const turn = openAgentTurn(grants, identity);
  const boundary = scope.graphReadScope?.value;
  return turn.run(() => {
    if (boundary !== undefined) {
      publishAgentTurnGraphRead(grants, {
        boundary,
        shielded: scope.privacyHandle !== undefined,
        ...(scope.privacyHandle !== undefined ? { privacyHandle: scope.privacyHandle } : {}),
        turnId: scope.turnId,
        ...(scope.sessionScope !== undefined ? { sessionScope: scope.sessionScope } : {}),
      });
    }
    return turnContext.run(scope, fn);
  });
}
