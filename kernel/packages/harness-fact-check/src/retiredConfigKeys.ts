/**
 * Config keys of the fact check plugin that carried its former name, and that
 * are gone.
 *
 * The kernel rewrites the stored configuration once, before plugins start
 * (`src/plugins/safetyPluginRename.ts`). A configuration that still carries a
 * former key after that (an imported profile, a hand-edited file) is not read
 * as its successor and not silently ignored (an `enforce` instance would fall
 * back to no check): activation is refused with a message naming the key to
 * set instead. This is the single place in the package the retired keys are
 * spelled.
 */

const RETIRED_PREFIX = 'verifier_';
const SUCCESSOR_PREFIX = 'fact_check_';

const SUFFIXES = [
  'enabled',
  'mode',
  'model',
  'max_claims',
  'amount_tolerance',
  'max_retries',
  'resample_on_borderline',
  'decision_model',
] as const;

/** Retired config key → the key that replaces it. */
export const RETIRED_CONFIG_KEYS: ReadonlyMap<string, string> = new Map(
  SUFFIXES.map((suffix) => [`${RETIRED_PREFIX}${suffix}`, `${SUCCESSOR_PREFIX}${suffix}`]),
);

/**
 * Thrown when the plugin's stored config still carries a retired key. The
 * kernel maps the class name to the activation failure `config_key_retired`.
 */
export class RetiredConfigKeyError extends Error {
  constructor(
    public readonly retiredKey: string,
    public readonly successorKey: string,
  ) {
    super(
      `config key '${retiredKey}' was renamed to '${successorKey}' (see docs/upgrading.md). ` +
        `Set '${successorKey}' and remove '${retiredKey}' from the configuration of @idaria/fact-check`,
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
