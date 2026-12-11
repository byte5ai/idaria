/**
 * The administrator is `admin` in code — the names the installed registry
 * (`installed.json`) stored under the former word, moved before any plugin
 * boots.
 *
 * Two names lived in that file, outside every SQL migration:
 *
 *   - `origin: 'operator'` on an entry an administrator installed. Left alone,
 *     the entry would carry a value no reader knows, and the store would stop
 *     telling an administrator's install from one of unknown origin.
 *   - the config key `ai_disclosure_operator_note` of `@idaria/orchestrator`:
 *     the administrator's own sentence in the AI disclosure. The plugin reads
 *     only `ai_disclosure_admin_note`; without the move the note would silently
 *     vanish from every answer.
 *
 * The cut is hard: nothing reads the old names afterwards. This module is the
 * single place they are spelled, and it only rewrites. It runs once per boot,
 * before the registry is loaded, and is idempotent: a file without the old
 * names is not written.
 */

import { promises as fs } from 'node:fs';

/** The plugin whose stored config carried the renamed key. */
const AGENT_RUNTIME_PLUGIN_ID = '@idaria/orchestrator';

const RETIRED_ORIGIN = 'operator';
const ORIGIN = 'admin';
const RETIRED_NOTE_KEY = 'ai_disclosure_operator_note';
const NOTE_KEY = 'ai_disclosure_admin_note';

export interface AdminRegistryRewrite {
  /** Entries whose `origin` was rewritten. */
  readonly origins: number;
  /** Config keys moved to their new name. */
  readonly configKeys: number;
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * Rewrites a parsed registry document in place. Exported for the test; the
 * boot path uses {@link rewriteAdminNamesInInstalledRegistry}.
 */
export function rewriteAdminNames(doc: unknown): AdminRegistryRewrite {
  let origins = 0;
  let configKeys = 0;
  const agents = asRecord(asRecord(doc)?.['agents']);
  if (!agents) return { origins, configKeys };
  for (const [id, raw] of Object.entries(agents)) {
    const entry = asRecord(raw);
    if (!entry) continue;
    if (entry['origin'] === RETIRED_ORIGIN) {
      entry['origin'] = ORIGIN;
      origins += 1;
    }
    const config = asRecord(entry['config']);
    if (id !== AGENT_RUNTIME_PLUGIN_ID || !config || !(RETIRED_NOTE_KEY in config)) continue;
    // A value already stored under the new key is the newer one and wins.
    if (!(NOTE_KEY in config)) config[NOTE_KEY] = config[RETIRED_NOTE_KEY];
    delete config[RETIRED_NOTE_KEY];
    configKeys += 1;
  }
  return { origins, configKeys };
}

/**
 * Moves the former names in the registry file at `filePath`. A missing file is
 * a fresh instance: nothing to do. A file that does not parse is left for the
 * registry's own `load()` to report. The write is atomic (tmp + rename), as
 * the registry writes it.
 */
export async function rewriteAdminNamesInInstalledRegistry(
  filePath: string,
  log: (line: string) => void = (line) => console.log(line),
): Promise<AdminRegistryRewrite> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { origins: 0, configKeys: 0 };
    throw err;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(raw);
  } catch {
    return { origins: 0, configKeys: 0 };
  }
  const result = rewriteAdminNames(doc);
  if (result.origins === 0 && result.configKeys === 0) return result;
  const tmp = `${filePath}.tmp-${String(process.pid)}-${String(Date.now())}`;
  await fs.writeFile(tmp, JSON.stringify(doc, null, 2), { mode: 0o600 });
  await fs.rename(tmp, filePath);
  log(
    `[installed-registry] renamed stored names: ${String(result.origins)} install origin(s) to 'admin', ` +
      `${String(result.configKeys)} config key(s) to '${NOTE_KEY}'`,
  );
  return result;
}
