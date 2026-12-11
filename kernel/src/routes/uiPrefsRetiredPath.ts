import type { MemoryStore } from '@idaria/plugin-api';

/**
 * The administrator is `admin` in code — a user's UI preferences were stored
 * in a file named after the former word (`…/<user>/operator.json`) and are
 * read from `…/<user>/admin.json` now.
 *
 * The files live in the memory store (a directory or a table, depending on
 * the backend), outside every SQL migration, so the move is done here: once
 * per router, before the first read or write. A value already stored under
 * the new name is the newer one and wins; the old file is removed either way.
 * Idempotent: once no old file is left there is nothing to move.
 *
 * This is the single place the old file name is spelled.
 */

export const UI_PREFS_ROOT = '/memories/ui-prefs/default';
export const UI_PREFS_FILE = 'admin.json';
const RETIRED_FILE = 'operator.json';

/** Moves every stored preference file to its new name; returns how many. */
export async function moveRetiredUiPrefs(store: MemoryStore): Promise<number> {
  if (!(await store.directoryExists(UI_PREFS_ROOT))) return 0;
  let moved = 0;
  for (const entry of await store.list(UI_PREFS_ROOT)) {
    if (!entry.isDirectory) continue;
    const retired = `${entry.virtualPath}/${RETIRED_FILE}`;
    if (!(await store.fileExists(retired))) continue;
    const current = `${entry.virtualPath}/${UI_PREFS_FILE}`;
    if (!(await store.fileExists(current))) {
      await store.writeFile(current, await store.readFile(retired));
    }
    await store.delete(retired);
    moved += 1;
  }
  return moved;
}

/**
 * {@link moveRetiredUiPrefs} once per caller. A move that fails is logged and
 * tried again on the next call, so one store hiccup does not leave the old
 * files behind for the life of the process.
 */
export function retiredUiPrefsMover(store: MemoryStore, log: (line: string) => void): () => Promise<void> {
  let done: Promise<void> | undefined;
  return () => {
    done ??= moveRetiredUiPrefs(store).then(
      (moved) => {
        if (moved > 0) log(`[ui-prefs] moved ${String(moved)} stored preference file(s) to ${UI_PREFS_FILE}`);
      },
      (err: unknown) => {
        done = undefined;
        log(`[ui-prefs] moving stored preference files failed, will retry: ${err instanceof Error ? err.message : String(err)}`);
      },
    );
    return done;
  };
}
