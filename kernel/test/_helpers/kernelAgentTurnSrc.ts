/**
 * {@link inKernelAgentTurn} for tests that import `@idaria/orchestrator` from
 * its sources (`packages/harness-agent-runtime/src`) instead of `dist`: the
 * agent turn and the turn scope must be the module instances the code under
 * test reads.
 */
import { turnIdentityOf } from '../../packages/harness-agent-runtime/src/kernelTurnIdentity.js';
import {
  turnContext,
  type AgentTurnGrants,
  type TurnContextValue,
} from '../../packages/harness-agent-runtime/src/turnContext.js';
import { openAgentTurn, publishAgentTurnGraphRead } from './kernelBootHandlesSrc.js';

const GRANTS_EVERYTHING: AgentTurnGrants = { isToolGranted: () => true, holdsPlugin: () => true };

/** Runs `fn` in `scope` and in an agent turn carrying `scope`'s identity and graph boundary. */
export function inKernelAgentTurn<T>(scope: TurnContextValue, fn: () => Promise<T>): Promise<T> {
  const identity = scope.agentSlug ? turnIdentityOf(scope.agentSlug, scope, scope.userId) : undefined;
  const turn = openAgentTurn(GRANTS_EVERYTHING, identity);
  const boundary = scope.graphReadScope?.value;
  return turn.run(() => {
    if (boundary !== undefined) {
      publishAgentTurnGraphRead(GRANTS_EVERYTHING, {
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
