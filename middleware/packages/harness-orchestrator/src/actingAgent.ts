import { AsyncLocalStorage } from 'node:async_hooks';

import { currentAgentTurn, type AgentTurnGrants, type AgentTurnSeal } from './turnContext.js';

/**
 * ADR-0393 — the agent kernel code is acting for OUTSIDE that agent's own
 * turn. An agent's fast lane decides before the turn starts, so no turn of
 * the agent exists yet; the kernel wrapper that owns the fast lane states the
 * agent here, and `ctx.tools.invoke` checks that agent's grants instead of
 * treating the call as agent-less.
 *
 * What is stated is the agent's grant check itself, not a name: nothing is
 * looked up later, so nothing can be answered by another registry entry.
 *
 * Kernel code only: this module is not part of `@idaria/plugin-api` and not a
 * published service.
 */
interface ActingScope {
  readonly grants: AgentTurnGrants;
  /** The agent turn the scope was entered in, if any. */
  readonly enteredIn: AgentTurnSeal | undefined;
}

const storage = new AsyncLocalStorage<ActingScope>();

export const actingAgent = {
  /** Runs `fn` as acting for the agent whose grant check is `grants`. */
  run<T>(grants: AgentTurnGrants, fn: () => T): T {
    return storage.run({ grants, enteredIn: currentAgentTurn()?.seal }, fn);
  },
};

/**
 * The grant check of the agent kernel code currently acts for, or `undefined`.
 *
 * A stated agent wins over the turn the scope was entered in (a consulted
 * agent's fast lane inside the asker's turn). An agent turn that STARTED
 * inside the scope wins back: whatever runs in that turn belongs to its agent.
 */
export function currentActingAgent(): AgentTurnGrants | undefined {
  const scope = storage.getStore();
  if (scope === undefined) return undefined;
  const turn = currentAgentTurn();
  if (turn !== undefined && turn.seal !== scope.enteredIn) return undefined;
  return scope.grants;
}
