/**
 * The stored configuration of the agent runtime plugin, moved to its current
 * key names before the plugin is activated.
 *
 * The first boot of every instance seeded three keys from the environment
 * under names that carried the former word for the runtime
 * (`bootstrapAgentRuntimeFromEnv`). They are data the kernel wrote, so the
 * kernel moves them: a stored value keeps its meaning under the new key, and
 * an instance that pinned a model or switched per-turn routing off keeps
 * that. This is a one-time rewrite, not a second name that is read: after it
 * the old key is gone from the stored configuration.
 *
 * What the rewrite cannot reach (a configuration written again under an old
 * key) is refused by the plugin's `activate()` with `config_key_retired`.
 *
 * The retired keys are not spelled here; they come from the one module of
 * the plugin that spells them.
 */

import { RETIRED_AGENT_RUNTIME_CONFIG_KEYS } from '@idaria/orchestrator/dist/retiredConfigKeys.js';

import { AGENT_RUNTIME_PLUGIN_ID } from './capabilityPlugins.js';
import type { InstalledRegistry } from './installedRegistry.js';

/**
 * Idempotent. Returns the keys that were moved (`old → new`), empty when
 * there was nothing to do. A value already stored under the new key wins: it
 * is the newer one, and the old key is dropped.
 */
export async function moveRetiredAgentRuntimeConfigKeys(
  registry: Pick<InstalledRegistry, 'get' | 'updateConfig'>,
  log: (message: string) => void = () => undefined,
): Promise<string[]> {
  const entry = registry.get(AGENT_RUNTIME_PLUGIN_ID);
  if (!entry) return [];
  const config: Record<string, unknown> = { ...(entry.config ?? {}) };
  const moved: string[] = [];
  for (const [retired, successor] of RETIRED_AGENT_RUNTIME_CONFIG_KEYS) {
    if (!(retired in config)) continue;
    if (!(successor in config)) config[successor] = config[retired];
    delete config[retired];
    moved.push(`${retired} → ${successor}`);
  }
  if (moved.length === 0) return [];
  await registry.updateConfig(AGENT_RUNTIME_PLUGIN_ID, config);
  log(`[bootstrap] ⚐ moved stored config keys of ${AGENT_RUNTIME_PLUGIN_ID}: ${moved.join(', ')}`);
  return moved;
}
