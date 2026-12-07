/**
 * #2507 / ADR-0409 — runs test code inside an agent turn the "kernel" opened,
 * with the identity of the given turn scope, and inside that scope. Readers
 * that decide reach or ownership read the agent turn's identity, not the
 * turn scope; a test that stands in for a turn has to open both, as the
 * orchestrator does.
 */
import {
  openAgentTurn,
  turnContext,
  turnIdentityOf,
  type AgentTurnGrants,
  type TurnContextValue,
} from '@idaria/orchestrator';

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
  return turn.run(() => turnContext.run(scope, fn));
}
