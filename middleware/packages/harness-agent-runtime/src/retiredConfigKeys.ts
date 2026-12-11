/**
 * ADR 0462 — config keys of the agent runtime plugin that named a helper by its
 * former word, and that are gone.
 *
 * A stored configuration that still carries one is not read as its successor
 * and not silently ignored (the routing slot would fall back to a class
 * default): activation is refused with a message naming the key to set
 * instead. This is the single place in the package the retired key is spelled.
 */

/** Retired config key → the key that replaces it. */
export const RETIRED_CONFIG_KEYS: ReadonlyMap<string, string> = new Map([['sub_agent_model', 'helper_model']]);

/** Thrown when the plugin's stored config still carries a retired key. */
export class RetiredConfigKeyError extends Error {
  constructor(
    public readonly retiredKey: string,
    public readonly successorKey: string,
  ) {
    super(
      `config key '${retiredKey}' was renamed to '${successorKey}' (ADR 0462). ` +
        `Set '${successorKey}' and remove '${retiredKey}' from the configuration of @idaria/orchestrator`,
    );
    this.name = 'RetiredConfigKeyError';
  }
}

/** Throws {@link RetiredConfigKeyError} for the first retired key that is set. */
export function assertNoRetiredConfigKey(get: (key: string) => unknown): void {
  for (const [retired, successor] of RETIRED_CONFIG_KEYS) {
    if (get(retired) !== undefined) throw new RetiredConfigKeyError(retired, successor);
  }
}
