import { SETTING_PLUGIN_SOURCE_LIST } from './pluginSourceConfigStore.js';
import type { UploadedPackageStore } from './uploadedPackageStore.js';

/**
 * Where a downloaded package came from, as the upload index records it:
 * `uploaded_by: 'source:<name>'` for a package the kernel fetched from the
 * plugin source `<name>`. The store reads the prefix to decide whether a local
 * package is a source's download (its tab, its update offer).
 */
export const SOURCE_UPLOADED_BY_PREFIX = 'source:';

/** `uploaded_by` of a package downloaded from the plugin source `name`. */
export function uploadedBySource(name: string): string {
  return `${SOURCE_UPLOADED_BY_PREFIX}${name}`;
}

// The prefix of the time when a plugin source was called a registry. Spelled
// here and nowhere else in the kernel.
const RETIRED_UPLOADED_BY_PREFIX = 'registry:';

/**
 * Moves the provenance of already downloaded packages to the current prefix,
 * before the catalog is built. The index is a plain file the kernel owns (no
 * hash chain, no signature), so it is rewritten instead of read in two
 * spellings; without this step every package downloaded before the rename
 * would look like a local upload: wrong tab, no update offer.
 *
 * Idempotent. Returns the ids it rewrote.
 */
export async function rewriteUploadedBySourcePrefix(
  store: Pick<UploadedPackageStore, 'list' | 'register'>,
  log: (msg: string) => void = (msg) => console.log(msg),
): Promise<string[]> {
  const rewritten: string[] = [];
  for (const pkg of store.list()) {
    if (!pkg.uploaded_by.startsWith(RETIRED_UPLOADED_BY_PREFIX)) continue;
    await store.register({ ...pkg, uploaded_by: uploadedBySource(pkg.uploaded_by.slice(RETIRED_UPLOADED_BY_PREFIX.length)) });
    rewritten.push(pkg.id);
  }
  if (rewritten.length > 0) {
    log(`[plugin-source] provenance of ${String(rewritten.length)} downloaded package(s) renamed to '${SOURCE_UPLOADED_BY_PREFIX}<name>'`);
  }
  return rewritten;
}

// The key of the time when a plugin source was called a registry.
const RETIRED_LIST_SETTING = 'registry.list';

/** The settings KV this step needs; `PlatformSettingsStore` satisfies it. */
export interface PluginSourceSettingMover {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

/**
 * Moves the stored list of plugin sources to its current settings key, before
 * the first-boot seed looks for it. Core migration 0159 does the same in SQL,
 * but it runs when the agent runtime activates; this step does not depend on
 * that, because a seed that ran first would write the public default under
 * the new key and the administrator's private sources would be lost.
 *
 * A list already stored under the current key wins; the retired row is then
 * only removed. Idempotent. Returns true when a list was moved.
 */
export async function movePluginSourceListSetting(
  settings: PluginSourceSettingMover,
  log: (msg: string) => void = (msg) => console.log(msg),
): Promise<boolean> {
  const retired = await settings.get<unknown>(RETIRED_LIST_SETTING);
  if (retired === null) return false;
  const moved = (await settings.get<unknown>(SETTING_PLUGIN_SOURCE_LIST)) === null;
  if (moved) await settings.set(SETTING_PLUGIN_SOURCE_LIST, retired);
  await settings.delete(RETIRED_LIST_SETTING);
  if (moved) log(`[plugin-source] stored source list moved to the settings key '${SETTING_PLUGIN_SOURCE_LIST}'`);
  return moved;
}
