/**
 * The Privacy Shield plugin and the fact check plugin got new ids with the
 * glossary rename of 2026-12-11. Their stored state is keyed by the id, and
 * built-ins are seeded by id: without this step the update would seed both
 * plugins as fresh installs. The deny-list, the cleared fields and the mask
 * switch of the shield would be gone, an `enforce` fact check would fall back
 * to "off", and the entries under the former ids would error as "not in
 * catalog". Nothing would say so.
 *
 * So the kernel moves the state once, before it loads the installed registry
 * and before any plugin starts:
 *
 *   - `installed.json`: the entry moves to the new id; the fact check's setup
 *     keys move to their new names; a stored privacy mode of the former
 *     default value moves to the new value, on every plugin;
 *   - `builtin-uninstalls.json`: an administrator's uninstall mark moves, so
 *     a plugin that was uninstalled on purpose is not seeded again;
 *   - the vault: the secrets of the former scope move to the new scope.
 *
 * The Postgres side (bindings, grants, stored values) is migration
 * `0157_privacy_shield_fact_check.sql`.
 *
 * Idempotent: a second run finds no former id and writes nothing. No alias:
 * after this step nothing reads the former names (hard cut). This module and
 * the migration are the places that spell them.
 */

import { promises as fs } from 'node:fs';
import path from 'node:path';

import type { SecretVault } from '../secrets/vault.js';

/** Former plugin id → the id that replaces it. */
export const RENAMED_SAFETY_PLUGIN_IDS: ReadonlyMap<string, string> = new Map([
  ['@idaria/plugin-privacy-guard', '@idaria/plugin-privacy-shield'],
  ['@idaria/verifier', '@idaria/fact-check'],
]);

const FACT_CHECK_ID = '@idaria/fact-check';

/** Former setup key of the fact check → the key that replaces it. */
export const RENAMED_FACT_CHECK_CONFIG_KEYS: ReadonlyMap<string, string> = new Map(
  [
    'enabled',
    'mode',
    'model',
    'max_claims',
    'amount_tolerance',
    'max_retries',
    'resample_on_borderline',
    'decision_model',
  ].map((suffix) => [`verifier_${suffix}`, `fact_check_${suffix}`]),
);

/** The kernel's per-plugin privacy mode key and the value that was renamed. */
const PRIVACY_MODE_KEY = '_privacy_mode';
export const RETIRED_PRIVACY_MODE_VALUE = 'guarded';
export const PRIVACY_MODE_SUCCESSOR_VALUE = 'shielded';

type Log = (message: string) => void;
type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One plugin's stored config with the former names moved. A value already
 * stored under the new key wins: it can only have been written after the
 * rename.
 */
export function renameSafetyConfig(pluginId: string, config: JsonRecord): { config: JsonRecord; changed: boolean } {
  let changed = false;
  const out: JsonRecord = {};
  for (const [key, value] of Object.entries(config)) {
    const successor = pluginId === FACT_CHECK_ID ? RENAMED_FACT_CHECK_CONFIG_KEYS.get(key) : undefined;
    if (successor !== undefined) {
      changed = true;
      if (!(successor in config)) out[successor] = value;
      continue;
    }
    if (key === PRIVACY_MODE_KEY && value === RETIRED_PRIVACY_MODE_VALUE) {
      changed = true;
      out[key] = PRIVACY_MODE_SUCCESSOR_VALUE;
      continue;
    }
    out[key] = value;
  }
  return { config: out, changed };
}

/**
 * The `agents` map of `installed.json` with the two entries moved to their new
 * ids and every config renamed. When an entry exists under both ids, the one
 * under the new id keeps its bookkeeping and takes the former entry's config
 * on top: the former entry is the one the administrator configured.
 */
export function renameInstalledAgents(agents: JsonRecord): { agents: JsonRecord; changes: string[] } {
  const changes: string[] = [];
  const out: JsonRecord = {};
  for (const [id, entry] of Object.entries(agents)) {
    if (!RENAMED_SAFETY_PLUGIN_IDS.has(id)) out[id] = entry;
  }
  for (const [former, successor] of RENAMED_SAFETY_PLUGIN_IDS) {
    const entry = agents[former];
    if (!isRecord(entry)) continue;
    const existing = out[successor];
    const formerConfig = isRecord(entry['config']) ? entry['config'] : {};
    out[successor] = isRecord(existing)
      ? { ...existing, config: { ...(isRecord(existing['config']) ? existing['config'] : {}), ...formerConfig } }
      : { ...entry, id: successor };
    changes.push(`${former} -> ${successor}`);
  }
  for (const [id, entry] of Object.entries(out)) {
    if (!isRecord(entry) || !isRecord(entry['config'])) continue;
    const renamed = renameSafetyConfig(id, entry['config']);
    if (!renamed.changed) continue;
    out[id] = { ...entry, config: renamed.config };
    changes.push(`config of ${id}`);
  }
  return { agents: out, changes };
}

async function readJson(filePath: string): Promise<JsonRecord | undefined> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw err;
  }
  const parsed: unknown = JSON.parse(raw);
  return isRecord(parsed) ? parsed : undefined;
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.rename-${String(process.pid)}.tmp`);
  await fs.writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await fs.rename(tmp, filePath);
}

/**
 * Rewrites `installed.json` and `builtin-uninstalls.json` in place. Must run
 * before `FileInstalledRegistry.load()` and `FileBuiltInOptOutStore.load()`.
 *
 * An unreadable `installed.json` throws: the registry's own load would throw
 * on it as well, and starting with fresh entries is the failure this step
 * exists to prevent. An unreadable uninstall list is left to its own loader
 * (which moves it aside).
 */
export async function migrateSafetyPluginFiles(options: {
  readonly installedRegistryPath: string;
  readonly builtInOptOutsPath: string;
  readonly log?: Log;
}): Promise<{ installed: string[]; optOuts: string[] }> {
  const log = options.log ?? (() => undefined);
  const result = { installed: [] as string[], optOuts: [] as string[] };

  const installed = await readJson(options.installedRegistryPath);
  if (installed !== undefined && isRecord(installed['agents'])) {
    const renamed = renameInstalledAgents(installed['agents']);
    if (renamed.changes.length > 0) {
      await writeJsonAtomic(options.installedRegistryPath, { ...installed, agents: renamed.agents });
      result.installed = renamed.changes;
      log(`[safety-plugin-rename] installed registry: ${renamed.changes.join(', ')}`);
    }
  }

  let optOuts: JsonRecord | undefined;
  try {
    optOuts = await readJson(options.builtInOptOutsPath);
  } catch {
    optOuts = undefined;
  }
  if (optOuts !== undefined && isRecord(optOuts['uninstalled'])) {
    const marks = { ...optOuts['uninstalled'] };
    for (const [former, successor] of RENAMED_SAFETY_PLUGIN_IDS) {
      if (!(former in marks)) continue;
      if (!(successor in marks)) marks[successor] = marks[former];
      delete marks[former];
      result.optOuts.push(`${former} -> ${successor}`);
    }
    if (result.optOuts.length > 0) {
      await writeJsonAtomic(options.builtInOptOutsPath, { ...optOuts, uninstalled: marks });
      log(`[safety-plugin-rename] uninstall marks: ${result.optOuts.join(', ')}`);
    }
  }
  return result;
}

/**
 * Moves the secrets of the former vault scopes to the new ones (the provider
 * key copy of the fact check, the detector credentials of the shield). A key
 * the new scope already holds is kept. Must run after the vault is loaded and
 * before any plugin starts. Logs names only, never a value.
 */
export async function migrateSafetyPluginVault(vault: SecretVault, log: Log = () => undefined): Promise<string[]> {
  const moved: string[] = [];
  for (const [former, successor] of RENAMED_SAFETY_PLUGIN_IDS) {
    const keys = await vault.listKeys(former);
    if (keys.length === 0) continue;
    const present = new Set(await vault.listKeys(successor));
    const entries: Record<string, string> = {};
    for (const key of keys) {
      const target = (successor === FACT_CHECK_ID ? RENAMED_FACT_CHECK_CONFIG_KEYS.get(key) : undefined) ?? key;
      if (present.has(target)) continue;
      const value = await vault.get(former, key);
      if (value !== undefined) entries[target] = value;
    }
    if (Object.keys(entries).length > 0) await vault.setMany(successor, entries);
    await vault.purge(former);
    moved.push(`${former} -> ${successor}`);
    log(`[safety-plugin-rename] vault scope ${former} -> ${successor} (${String(keys.length)} key(s))`);
  }
  return moved;
}
