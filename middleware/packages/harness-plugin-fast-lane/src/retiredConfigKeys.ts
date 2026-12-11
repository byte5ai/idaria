/**
 * Setup keys of the fast lane that carried the feature's former word, and
 * that are gone (glossary rename of 2026-12-11).
 *
 * The kernel rewrites them in the stored configuration before any plugin
 * starts (`middleware/src/plugins/fastLaneStoredConfig.ts`), so an instance
 * that had switched the fast lane off keeps it off. A configuration that
 * still carries one when the plugin starts was written past that step. It is
 * not read as its successor and not silently ignored (an empty tool list is
 * the kill switch, and ignoring it would switch the fast lane on): activation
 * is refused with a message naming the key to set instead.
 *
 * This is the single place in the package the retired keys are spelled.
 */

const RETIRED_PREFIX = 'fast_path_';
const CURRENT_PREFIX = 'fast_lane_';

/** The setup fields of `manifest.yaml`, without their prefix. */
const SETUP_KEY_SUFFIXES = [
  'tools',
  'generic_tools',
  'agent_tools',
  'channels',
  'timezone',
  'answer_cache',
  'decision_model',
  'decision_direct_plans',
  'decision_canvas',
] as const;

/** Retired config key → the key that replaces it. */
export const RETIRED_CONFIG_KEYS: ReadonlyMap<string, string> = new Map(
  SETUP_KEY_SUFFIXES.map((suffix) => [`${RETIRED_PREFIX}${suffix}`, `${CURRENT_PREFIX}${suffix}`]),
);

/** Thrown when the plugin's stored config still carries a retired key. */
export class RetiredConfigKeyError extends Error {
  constructor(
    public readonly retiredKey: string,
    public readonly successorKey: string,
  ) {
    super(
      `config key '${retiredKey}' was renamed to '${successorKey}' (fast path is called fast lane). ` +
        `Set '${successorKey}' and remove '${retiredKey}' from the configuration of @idaria/fast-path`,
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
