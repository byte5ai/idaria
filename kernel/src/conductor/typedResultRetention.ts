// ADR 0417 — person fields of typed action results leave a run after the
// workflow's retention (`graph.retention.personalDataDays`, default 90 days).
//
// `personal_data_until` is fixed when the step row is written, so the sweep needs no
// graph: it reads the rows that are due, strips their person fields
// (`removePersonalData`) and stamps `personal_data_removed_at`. Repeating it is
// harmless: a stamped row is never selected again, and the write is guarded on the
// stamp being absent.

import type { ConductorRunStore } from './runStore.js';
import { removePersonalData, WORKFLOW_ACTION_RESULT_KIND, type StoredActionResult } from './typedActionResult.js';

/** Rows per batch, and batches per tick: at most 10 000 rows per tick. */
const BATCH_SIZE = 200;
const MAX_BATCHES_PER_TICK = 50;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 h

export type TypedResultRetentionStore = Pick<ConductorRunStore, 'personalDataDue' | 'storePersonalDataRemoved'>;

/**
 * A due result without its person fields. A kind this build does not know, or data
 * of an unexpected shape (a row written by another build, a hand edit), cannot be
 * stripped field by field: its data goes entirely, rather than outliving the
 * retention or stopping the sweep at the oldest row for ever.
 */
function strippedResult(result: StoredActionResult): StoredActionResult {
  const emptied = { kind: result.kind, data: { summary: [], items: [] } };
  if (result.kind !== WORKFLOW_ACTION_RESULT_KIND) return emptied;
  try {
    return { kind: result.kind, data: removePersonalData(result.data) };
  } catch {
    return emptied;
  }
}

/** One sweep over every due row (bounded); returns how many rows it changed. */
export async function sweepTypedResultPersonalData(store: TypedResultRetentionStore): Promise<number> {
  let changed = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch += 1) {
    const due = await store.personalDataDue(BATCH_SIZE);
    for (const row of due) {
      if (await store.storePersonalDataRemoved(row.id, strippedResult(row.result))) changed += 1;
    }
    if (due.length < BATCH_SIZE) break;
  }
  return changed;
}

/**
 * Start the sweep: an unref'd interval plus an eager first pass (a process that
 * restarts more often than the interval must still enforce the retention). A failed
 * tick is logged and the next one retries.
 */
export function startTypedResultRetention(opts: {
  store: TypedResultRetentionStore;
  intervalMs?: number;
  log?: (msg: string) => void;
}): { stop: () => void } {
  const log = opts.log ?? ((): void => undefined);
  const tick = async (): Promise<void> => {
    try {
      const changed = await sweepTypedResultPersonalData(opts.store);
      if (changed > 0) log(`[conductor] removed person fields from ${String(changed)} typed step result(s) past retention`);
    } catch (err) {
      log(`[conductor] typed-result retention sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  return { stop: () => clearInterval(timer) };
}
