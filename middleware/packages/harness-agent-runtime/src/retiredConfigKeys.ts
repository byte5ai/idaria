/**
 * Config keys of the agent runtime plugin that are gone: the one that named a
 * helper by its former word (ADR 0462), and the three that carried the former
 * word for the runtime itself.
 *
 * A stored configuration that still carries one is not read as its successor
 * and not silently ignored (the model slot would fall back to a class
 * default, per-turn routing to its default): activation is refused with a
 * message naming the key to set instead. This is the single place in the
 * package the retired keys are spelled.
 */

/** Retired config key → the key that replaces it (ADR 0462, the helper). */
export const RETIRED_CONFIG_KEYS: ReadonlyMap<string, string> = new Map([['sub_agent_model', 'helper_model']]);

/** Retired config key → the key that replaces it (the runtime's own three keys). */
export const RETIRED_AGENT_RUNTIME_CONFIG_KEYS: ReadonlyMap<string, string> = new Map([
  ['orchestrator_model', 'model'],
  ['orchestrator_max_tokens', 'max_tokens'],
  ['orchestrator_model_routing', 'model_routing'],
]);

/** Where the rename of a retired key is recorded; shown in the refusal. */
const RENAME_RECORD: ReadonlyMap<string, string> = new Map([['sub_agent_model', 'ADR 0462']]);
const DEFAULT_RENAME_RECORD = "the agent runtime's names, docs/upgrading.md";

/** Thrown when the plugin's stored config still carries a retired key. */
export class RetiredConfigKeyError extends Error {
  constructor(
    public readonly retiredKey: string,
    public readonly successorKey: string,
  ) {
    super(
      `config key '${retiredKey}' was renamed to '${successorKey}' (${RENAME_RECORD.get(retiredKey) ?? DEFAULT_RENAME_RECORD}). ` +
        `Set '${successorKey}' and remove '${retiredKey}' from the configuration of @idaria/orchestrator`,
    );
    this.name = 'RetiredConfigKeyError';
  }
}

/** Throws {@link RetiredConfigKeyError} for the first retired key that is set. */
export function assertNoRetiredConfigKey(get: (key: string) => unknown): void {
  for (const [retired, successor] of [...RETIRED_CONFIG_KEYS, ...RETIRED_AGENT_RUNTIME_CONFIG_KEYS]) {
    if (get(retired) !== undefined) throw new RetiredConfigKeyError(retired, successor);
  }
}
