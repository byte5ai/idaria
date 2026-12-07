import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * ADR-0393 — the agent kernel code is acting for OUTSIDE that agent's own
 * turn. An agent's fast lane decides before the turn starts, so there is no
 * `turnContext` naming the agent yet; the kernel wrapper that owns the fast
 * lane states the agent here, and `ctx.tools.invoke` checks that agent's
 * grants instead of treating the call as agent-less.
 *
 * Set by kernel code only (`wrapChatAgentWithFastPath`). It wins over an
 * ambient turn: a fast lane that runs while another agent's turn is on the
 * stack (a consultation) still acts for its own agent.
 *
 * One store per PROCESS, not per module instance: the scope is entered in
 * this package and read by the kernel's plugin context, and the two may
 * resolve different copies of the package.
 */
const STORE_KEY = Symbol.for('idaria.orchestrator.actingAgent');

function store(): AsyncLocalStorage<string> {
  const slots = globalThis as unknown as Record<symbol, AsyncLocalStorage<string> | undefined>;
  const existing = slots[STORE_KEY];
  if (existing) return existing;
  const created = new AsyncLocalStorage<string>();
  slots[STORE_KEY] = created;
  return created;
}

export const actingAgent = {
  /** Runs `fn` as acting for the agent with this slug. */
  run<T>(agentSlug: string, fn: () => T): T {
    return store().run(agentSlug, fn);
  },
  /** The slug of the agent the current call acts for, or `undefined`. */
  current(): string | undefined {
    return store().getStore();
  },
};
