/**
 * Per-Agent tool hydration of the multi-agent registry.
 *
 * Every per-Agent agent runtime the registry builds starts without the Agent's
 * DB-defined helper tools (Agent Builder P2/P4); the kernel registers them
 * once the registry exists, again on every rebuild of an Agent, and again on
 * every re-activation of the agent runtime plugin, which publishes a fresh
 * registry.
 *
 * Spec 2042 §5.10 — plugins contribute no domain tools any more. The retired
 * agent runtime exposed one `query_<short>` tool per agent plugin that had to
 * be reconciled across every agent runtime; a capability plugin's tools live in
 * the kernel-wide native tool registry instead and are gated per agent there.
 */

/** The slice of a per-Agent registry entry the hydration reads. */
export interface HydratableAgent {
  readonly agent: { readonly slug: string };
  readonly built: unknown;
}

/** The slice of the per-Agent agent runtime registry the hydration drives. */
export interface HydratableRegistry<B> {
  list(): readonly (HydratableAgent & { readonly built: B })[];
  setOnAgentBuilt(cb: (slug: string, built: B) => void): void;
}

export interface HydrateRegistryDeps<B> {
  /** Registers the Agent's DB-defined helper tools; returns how many. */
  readonly hydrateHelperTools: (slug: string, built: B) => number;
  readonly log: (message: string) => void;
}

/**
 * Hydrate every per-Agent agent runtime of `reg` with its helper tools, and
 * install the `onAgentBuilt` hook that keeps a rebuilt Agent hydrated.
 *
 * Runs at boot AND on every re-activation of the agent runtime plugin
 * (provider switch, secret save, reactivate): a re-activation publishes a NEW
 * registry whose agent runtimes carry no tools and no hook, so hydrating only
 * the boot instance left every agent without its helpers until the next
 * restart. Returns the number of registrations made.
 */
export function hydrateAgentRegistry<B>(
  reg: HydratableRegistry<B>,
  deps: HydrateRegistryDeps<B>,
): number {
  let attached = 0;
  for (const entry of reg.list()) {
    attached += deps.hydrateHelperTools(entry.agent.slug, entry.built);
  }
  deps.log(
    `registry agent runtimes: hydrated with ${String(attached)} helper tool registrations across ${String(reg.list().length)} agent(s)`,
  );
  // A later `reload()` that REBUILDS an Agent (model_routing / instructions
  // change, …) re-hydrates the new agent runtime.
  reg.setOnAgentBuilt((slug, built) => {
    const subTools = deps.hydrateHelperTools(slug, built);
    deps.log(`registry: agent runtime for "${slug}" hydrated with ${String(subTools)} helper tool(s)`);
  });
  return attached;
}

export interface AgentToolRebinderDeps<R> {
  /** The LIVE per-Agent registry (`agentRuntimeRegistry@1`). */
  readonly getRegistry: () => R | undefined;
  readonly log: (message: string) => void;
}

export interface AgentToolRebinder<R> {
  /** Install the registry hydration (absent on a registry-less host). */
  setRegistryHydrator(hydrate: (reg: R) => void): void;
  /** Re-hydrate the LIVE registry after a re-activation of the agent runtime plugin. */
  rebind(): void;
}

/**
 * The kernel's half of every re-activation of `@idaria/orchestrator`
 * (provider key save, model assignment, OAuth login, setup editor, provider
 * switch — all of them end in `toolPluginRuntime.onActivated`). The plugin
 * publishes a fresh per-Agent registry (#1345, #1400); `rebind` resolves it
 * LIVE and hydrates it, so it works the same on a key-less first boot, where
 * none existed when the kernel wired up (#1358).
 */
export function createAgentToolRebinder<R>(
  deps: AgentToolRebinderDeps<R>,
): AgentToolRebinder<R> {
  let hydrateRegistry: ((reg: R) => void) | undefined;
  return {
    setRegistryHydrator(hydrate) {
      hydrateRegistry = hydrate;
    },
    rebind() {
      const reg = deps.getRegistry();
      if (reg && hydrateRegistry) hydrateRegistry(reg);
      deps.log(
        `agent runtime re-activated — agent tools re-bound (registry=${reg && hydrateRegistry ? 'yes' : 'no'})`,
      );
    },
  };
}
