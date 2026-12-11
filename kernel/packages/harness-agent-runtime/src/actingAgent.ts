import { AsyncLocalStorage } from 'node:async_hooks';

import { consumerHandles } from './bootHandles.js';

import {
  currentAgentTurnKey,
  outsideAgentTurn,
  freezeAgentTurnIdentity,
  type AgentTurnGrants,
  type AgentTurnIdentity,
} from './turnContext.js';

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
  /** #2507 — the agent and person the stated work is for, frozen at entry. */
  readonly identity: AgentTurnIdentity | undefined;
  /** The agent turn the scope was entered in ({@link currentAgentTurnKey}). */
  readonly enteredIn: object | null | undefined;
  /** False once the stated work returned: a timer it left behind acts for nobody. */
  active: boolean;
}

const storage = new AsyncLocalStorage<ActingScope>();

/** Runs `fn` as acting for the agent whose grant check is `grants`, for
 *  `identity` (#2507), until it settles. */
export interface ActingAgentRunner {
  run<T>(grants: AgentTurnGrants, fn: () => Promise<T>, identity?: AgentTurnIdentity): Promise<T>;
}

/**
 * #2716 / ADR 0442 — the one way to state an acting agent. Slots: the fast
 * lane (`fastLane`) and the kernel's `ctx.tools.invoke` gate (`toolInvoke`)
 * take theirs when their modules load; `kernel` is the kernel's boot slot. A
 * second take throws. Not in the package index.
 */
export const installActingAgent = consumerHandles<'fastLane' | 'kernel' | 'toolInvoke', ActingAgentRunner, 'fastLane' | 'toolInvoke'>(
  'acting agent',
  ['fastLane', 'kernel', 'toolInvoke'],
  {
    async run<T>(grants: AgentTurnGrants, fn: () => Promise<T>, identity?: AgentTurnIdentity): Promise<T> {
      const scope: ActingScope = {
        grants,
        identity: identity !== undefined ? freezeAgentTurnIdentity(identity) : undefined,
        enteredIn: currentAgentTurnKey(),
        active: true,
      };
      try {
        return await storage.run(scope, fn);
      } finally {
        scope.active = false;
      }
    },
  },
  { fastLane: 'fast-lane wrapper', toolInvoke: 'ctx.tools.invoke gate' },
);

/**
 * #2507 / ADR-0409 — runs `fn` for no agent: outside every agent turn and
 * every acting scope, so neither the grant check nor `kernelTurnIdentity()`
 * finds an agent in it. For work the kernel runs on a plugin's own account
 * (`ctx.tools.invoke` on an administrator grant or a declared dependency).
 */
export function runForNoAgent<T>(fn: () => T): T {
  const none: ActingScope = { grants: NO_GRANTS, identity: undefined, enteredIn: null, active: false };
  return storage.run(none, () => outsideAgentTurn(fn));
}

const NO_GRANTS: AgentTurnGrants = { isToolGranted: () => false, holdsPlugin: () => false };

/**
 * The grant check of the agent kernel code currently acts for, or `undefined`.
 *
 * A stated agent wins over the turn the scope was entered in (a consulted
 * agent's fast lane inside the asker's turn). An agent turn that STARTED
 * inside the scope wins back, also after it ended: whatever runs in that turn
 * belongs to its agent, never to the scope around it.
 */
export function currentActingAgent(): AgentTurnGrants | undefined {
  return currentActingScope()?.grants;
}

/** The identity the current acting scope was stated with ({@link currentActingAgent}). */
export function currentActingIdentity(): AgentTurnIdentity | undefined {
  return currentActingScope()?.identity;
}

function currentActingScope(): ActingScope | undefined {
  const scope = storage.getStore();
  if (scope === undefined || !scope.active) return undefined;
  if (currentAgentTurnKey() !== scope.enteredIn) return undefined;
  return scope;
}
