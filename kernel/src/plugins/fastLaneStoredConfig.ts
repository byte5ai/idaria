import type { InstalledRegistry } from './installedRegistry.js';

/**
 * The fast lane's stored setup values, moved to their current keys before any
 * plugin starts.
 *
 * The plugin keeps its id (`@idaria/fast-path` keys its installed record, its
 * vault scope and its memory tree), but its setup keys follow the glossary:
 * what was stored under the retired prefix is read under `fast_lane_` now.
 * Without this step the plugin would refuse to start over the retired keys
 * (`retiredConfigKeys.ts` of the package), and a kernel that merely ignored
 * them would switch the fast lane back on for an instance whose administrator
 * had emptied the tool list or set the channels to `none`.
 *
 * Idempotent: a record without a retired key is left alone. Where both
 * spellings are stored, the current one wins and the retired one is dropped.
 * Nothing is aliased: after this step the retired keys are gone from
 * `installed.json`.
 *
 * This is the single place the kernel spells the retired prefix.
 */
export const FAST_LANE_PLUGIN_ID = '@idaria/fast-path';
const RETIRED_KEY_PREFIX = 'fast_path_';
const CURRENT_KEY_PREFIX = 'fast_lane_';

/** The config with every retired key moved to its successor; `undefined` when there is none. */
export function fastLaneConfigWithCurrentKeys(config: Readonly<Record<string, unknown>>): Record<string, unknown> | undefined {
  const retired = Object.keys(config).filter((key) => key.startsWith(RETIRED_KEY_PREFIX));
  if (retired.length === 0) return undefined;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!key.startsWith(RETIRED_KEY_PREFIX)) next[key] = value;
  }
  for (const key of retired) {
    const successor = `${CURRENT_KEY_PREFIX}${key.slice(RETIRED_KEY_PREFIX.length)}`;
    if (!Object.hasOwn(next, successor)) next[successor] = config[key];
  }
  return next;
}

/**
 * Rewrites the installed fast-lane record in place. Returns the keys it
 * moved, in stored order (empty when there was nothing to do).
 */
export async function rewriteFastLaneStoredConfig(
  installed: Pick<InstalledRegistry, 'get' | 'updateConfig'>,
  log: (msg: string) => void = (msg) => console.log(msg),
): Promise<string[]> {
  const entry = installed.get(FAST_LANE_PLUGIN_ID);
  if (!entry) return [];
  const next = fastLaneConfigWithCurrentKeys(entry.config);
  if (!next) return [];
  const moved = Object.keys(entry.config).filter((key) => key.startsWith(RETIRED_KEY_PREFIX));
  await installed.updateConfig(FAST_LANE_PLUGIN_ID, next);
  log(`[fast-lane] stored setup keys renamed to ${CURRENT_KEY_PREFIX}*: ${moved.join(', ')}`);
  return moved;
}
