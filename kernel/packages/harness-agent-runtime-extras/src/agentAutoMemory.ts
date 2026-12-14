/**
 * #2610 / ADR-0428 — the per-agent automatic memory switch, read by the
 * extras' own background writers (the scratch promotion reaper).
 *
 * The one reader of `agents.auto_memory` is the kernel's
 * `ConfigStore.readAutoMemory` (`@idaria/orchestrator`, service
 * `configStore`); `agents` is read in the config store only (guard
 * `agentTombstoneReaders.test.ts`). This module asks that reader, resolved at
 * each read, because the store appears only once the agent runtime is active.
 * Read live before every write, no cache. Fail closed: only an explicit `true`
 * allows the write; no store, no live row, a non-boolean value and a failing
 * read all count as off.
 */

/** Whether one agent's automatic memory may write now. Never rejects. */
export type AgentMemoryAllowed = (agentSlug: string) => Promise<boolean>;

/** The part of the kernel's `configStore` this gate reads. */
export interface AutoMemoryReaderSource {
  readAutoMemory?: (slug: string) => Promise<boolean | undefined>;
}

/** The gate over the kernel's reader; `resolveStore` runs at every read. */
export function agentAutoMemoryGate(
  resolveStore: () => AutoMemoryReaderSource | undefined,
  log: (msg: string) => void = (msg) => {
    console.warn(msg);
  },
): AgentMemoryAllowed {
  return async (agentSlug) => {
    if (agentSlug.length === 0) return false;
    try {
      // Called on the store, never detached: `ConfigStore.readAutoMemory`
      // is a method that reads `this.pool`.
      const store = resolveStore();
      if (typeof store?.readAutoMemory !== 'function') {
        log(`[auto-memory] no agent config store to read the switch of agent ${agentSlug}: automatic memory skipped (fail closed)`);
        return false;
      }
      const value = await store.readAutoMemory(agentSlug);
      if (value === true) return true;
      if (typeof value !== 'boolean') {
        log(`[auto-memory] switch of agent ${agentSlug} not readable: automatic memory skipped (fail closed)`);
      }
      return false;
    } catch (err) {
      log(
        `[auto-memory] reading the switch of agent ${agentSlug} failed: automatic memory skipped (fail closed): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  };
}
