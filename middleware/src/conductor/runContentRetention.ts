// ADR 0443 — a finished run's content leaves after the workflow's retention (#2641).
//
// An ended run (`completed`, `failed`, `cancelled`) is due at `ended_at +
// graph.retention.personalDataDays` of the workflow version it ran on (1–365, absent
// or invalid = 90: the knob and default of ADR 0417). A version's graph never
// changes, so the date is as fixed as ADR 0417's `personal_data_until`; it is
// computed here rather than stamped on every path that ends a run.
//
// What goes: the run context (→ `{}`), the run's and its steps' error texts and label
// sets, the steps' typed results and error details, the human steps' texts (→ '') and
// answers (→ JSON null). What stays is system data: ids, status, trigger kind and
// source (ids only, ADR 0435), times, error codes, the step list, await status,
// principals and responders. `content_removed_at` marks the run; a stamped run is
// never selected again, so repeating a sweep is harmless.

import type { Pool } from 'pg';

import { DEFAULT_PERSONAL_DATA_RETENTION_DAYS, MAX_PERSONAL_DATA_RETENTION_DAYS } from '@idaria/conductor-core';

/** Runs per batch, and batches per tick: at most 5 000 runs per tick. */
const BATCH_SIZE = 100;
const MAX_BATCHES_PER_TICK = 50;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 h, like ADR 0417's sweep
/**
 * A completed or failed run whose workflow follow-ups (ADR 0435) are not evaluated
 * yet is kept until they are, so the reconcile never reads an emptied source run —
 * but not for ever: past this age the reconcile window (24 h) is long over.
 */
const FOLLOW_UP_HOLD = '2 days';

/** The run's retention in days, read from its version's graph like `personalDataRetentionDays`. */
const DAYS_SQL = `(CASE
    WHEN jsonb_typeof(v.graph->'retention'->'personalDataDays') = 'number'
     AND (v.graph->'retention'->>'personalDataDays')::numeric BETWEEN 1 AND $3::int
     AND (v.graph->'retention'->>'personalDataDays')::numeric % 1 = 0
    THEN (v.graph->'retention'->>'personalDataDays')::int
    ELSE $2::int END)`;

export class ConductorRunContentRetention {
  constructor(private readonly pool: Pool) {}

  /**
   * Blank up to `limit` due runs in one transaction; returns how many. Rows are
   * locked `SKIP LOCKED`, so two replicas never sweep the same run, and a run a
   * user purge holds is taken on a later tick.
   */
  async removeDue(limit: number): Promise<number> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `SELECT r.id FROM conductor_runs r
           JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
          WHERE r.ended_at IS NOT NULL AND r.content_removed_at IS NULL
            AND r.status IN ('completed', 'failed', 'cancelled')
            AND r.ended_at <= now() - interval '1 day'
            AND r.ended_at + make_interval(days => ${DAYS_SQL}) <= now()
            AND (r.status = 'cancelled' OR r.follow_ups_evaluated_at IS NOT NULL
                 OR r.ended_at < now() - interval '${FOLLOW_UP_HOLD}')
          ORDER BY r.ended_at ASC
          LIMIT $1
          FOR UPDATE OF r SKIP LOCKED`,
        [limit, DEFAULT_PERSONAL_DATA_RETENTION_DAYS, MAX_PERSONAL_DATA_RETENTION_DAYS],
      );
      const ids = rows.map((r) => r.id);
      if (ids.length === 0) {
        await client.query('COMMIT');
        return 0;
      }
      await client.query(
        `UPDATE conductor_run_steps
            SET result = NULL, error_message = NULL, error_detail = NULL, discretion_labels = NULL
          WHERE run_id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query(
        `UPDATE conductor_await_responses resp SET response = 'null'::jsonb
           FROM conductor_awaits a
          WHERE a.id = resp.await_id AND a.run_id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query(`UPDATE conductor_awaits SET message = '' WHERE run_id = ANY($1::uuid[])`, [ids]);
      await client.query(
        `UPDATE conductor_runs
            SET context = '{}'::jsonb, error_message = NULL, discretion_labels = NULL,
                content_removed_at = now()
          WHERE id = ANY($1::uuid[])`,
        [ids],
      );
      await client.query('COMMIT');
      return ids.length;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export type RunContentRetentionStore = Pick<ConductorRunContentRetention, 'removeDue'>;

/** One sweep over every due run (bounded); returns how many runs it blanked. */
export async function sweepRunContent(store: RunContentRetentionStore): Promise<number> {
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch += 1) {
    const n = await store.removeDue(BATCH_SIZE);
    removed += n;
    if (n < BATCH_SIZE) break;
  }
  return removed;
}

/**
 * Start the sweep: an unref'd interval plus an eager first pass (a process that
 * restarts more often than the interval must still enforce the retention). A failed
 * tick is logged and the next one retries.
 */
export function startRunContentRetention(opts: {
  store: RunContentRetentionStore;
  intervalMs?: number;
  log?: (msg: string) => void;
}): { stop: () => void } {
  const log = opts.log ?? ((): void => undefined);
  const tick = async (): Promise<void> => {
    try {
      const removed = await sweepRunContent(opts.store);
      if (removed > 0) log(`[conductor] removed the content of ${String(removed)} ended run(s) past retention`);
    } catch (err) {
      log(`[conductor] run-content retention sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  return { stop: () => clearInterval(timer) };
}
