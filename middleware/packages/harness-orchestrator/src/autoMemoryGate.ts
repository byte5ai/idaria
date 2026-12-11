/**
 * #2582 / ADR-0428 — the per-agent automatic memory switch at run time.
 *
 * The automatic memory writers (fact extraction over a written turn,
 * auto-promotion of a turn to memorable knowledge) read the answer and the
 * tool digest. Content an agent fetched with a tool reaches long-term memory
 * through them, and prompt rules do not stop that. The administrator switches them
 * off per agent (`agents.auto_memory`).
 *
 * The switch is read LIVE before every extraction, not taken from the build-
 * time config: an extraction may run after the verifier committed the pass,
 * on an orchestrator built before the administrator flipped the switch. Fail
 * closed: only an explicit `true` lets an extraction run; no reader, no agent
 * row, a non-boolean value or a failing read all skip it.
 */

/** Live read of an agent's switch, by slug. `undefined` = not readable. */
export type AutoMemoryReader = (agentSlug: string) => Promise<boolean | undefined>;

/** Asked before each automatic memory write of one agent. Never rejects. */
export type MemoryExtractionAllowed = () => Promise<boolean>;

/** The gate of one agent's orchestrator over the kernel's reader. */
export function autoMemoryGate(
  reader: AutoMemoryReader | undefined,
  agentSlug: string,
  log: (msg: string) => void = (msg) => {
    console.warn(msg);
  },
): MemoryExtractionAllowed {
  return async () => {
    if (reader === undefined) {
      log(`[auto-memory] no reader for agent ${agentSlug}: automatic memory skipped (fail closed)`);
      return false;
    }
    try {
      const enabled = await reader(agentSlug);
      if (enabled === true) return true;
      if (enabled === undefined) {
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

/** The gate an orchestrator without one uses: nothing is written. */
export const AUTO_MEMORY_CLOSED: MemoryExtractionAllowed = () => Promise.resolve(false);

/**
 * A gate as its callers use it: absent → closed, and a rejecting or throwing
 * gate (an `OrchestratorOptions` caller's own) reads as off instead of
 * breaking the turn — the kernel's {@link autoMemoryGate} never rejects.
 */
/**
 * A turn row as the agent's switch lets it be stored: unchanged while it reads
 * on, otherwise tail-only (kept for its conversation, not as knowledge).
 */
export async function asRemembered<T extends { tailOnly?: boolean }>(
  gate: MemoryExtractionAllowed | undefined,
  row: T,
): Promise<T> {
  return (await settledGate(gate)()) ? row : { ...row, tailOnly: true };
}

export function settledGate(gate: MemoryExtractionAllowed | undefined): MemoryExtractionAllowed {
  if (gate === undefined) return AUTO_MEMORY_CLOSED;
  return async () => {
    try {
      return (await gate()) === true;
    } catch {
      return false;
    }
  };
}

