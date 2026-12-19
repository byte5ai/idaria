/**
 * Which tools the field classification clears: every field the kernel has
 * seen of the tool passes the Privacy Shield unmasked. Read where a result
 * passed the shield raw (administrator bypass), to decide whether that result
 * counts as personal data.
 *
 * The answer comes from memory and never waits for the database: the dispatch
 * of a tool call asks it. A tool is cleared only by a loaded list; before the
 * first load, after a failed load and for a tool the list does not know, the
 * answer is "not cleared".
 */

import type { FieldStatus } from './engine.js';
import type { FieldCandidate, FieldClassificationStore } from './store.js';

/** The statuses under which the shield passes a field unmasked. */
const UNMASKED: ReadonlySet<FieldStatus> = new Set<FieldStatus>(['confirmed', 'auto_approved']);

/** How long a loaded list answers before the next question reloads it. */
export const CLEARED_TOOLS_TTL_MS = 60_000;

/** The tools with at least one field, all of them passed unmasked. */
export function clearedToolsOf(candidates: readonly Pick<FieldCandidate, 'toolName' | 'status'>[]): Set<string> {
  const cleared = new Set<string>();
  const masked = new Set<string>();
  for (const candidate of candidates) {
    if (UNMASKED.has(candidate.status)) cleared.add(candidate.toolName);
    else masked.add(candidate.toolName);
  }
  for (const tool of masked) cleared.delete(tool);
  return cleared;
}

export interface ClearedTools {
  /** True only when the loaded list clears the tool. Starts a reload when
   *  the list is older than the TTL; the answer is the list as it is. */
  isCleared(toolName: string): boolean;
  /** Load the list now. Never rejects: a failed load keeps no tool cleared. */
  refresh(): Promise<void>;
}

export function createClearedTools(deps: {
  readonly store: Pick<FieldClassificationStore, 'list'>;
  readonly now?: () => number;
  readonly ttlMs?: number;
  readonly log?: (message: string) => void;
}): ClearedTools {
  const now = deps.now ?? Date.now;
  const ttlMs = deps.ttlMs ?? CLEARED_TOOLS_TTL_MS;
  let cleared: ReadonlySet<string> = new Set();
  let loadedAt: number | undefined;
  let loading: Promise<void> | undefined;

  const refresh = (): Promise<void> => {
    loading ??= deps.store
      .list()
      .then((candidates) => {
        cleared = clearedToolsOf(candidates);
      })
      .catch((err: unknown) => {
        cleared = new Set();
        deps.log?.(`[field-classification] cleared tools not loaded: ${err instanceof Error ? err.message : String(err)}`);
      })
      .finally(() => {
        loadedAt = now();
        loading = undefined;
      });
    return loading;
  };

  return {
    isCleared(toolName) {
      if (loadedAt === undefined || now() - loadedAt >= ttlMs) void refresh();
      return cleared.has(toolName);
    },
    refresh,
  };
}
