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

/**
 * The run's retention in days, read from its version's graph like
 * `personalDataRetentionDays`. Nested CASEs, because SQL does not promise to
 * short-circuit AND: a string never reaches the numeric cast, and a stored `7.0`
 * (jsonb keeps the scale) is cast through numeric, so no hand-edited graph can make
 * the query throw and stop every later sweep.
 */
const DAYS_SQL = `(CASE WHEN jsonb_typeof(v.graph->'retention'->'personalDataDays') = 'number' THEN
      CASE WHEN (v.graph->'retention'->>'personalDataDays')::numeric BETWEEN 1 AND $3::int
            AND (v.graph->'retention'->>'personalDataDays')::numeric % 1 = 0
           THEN (v.graph->'retention'->>'personalDataDays')::numeric::int
           ELSE $2::int END
    ELSE $2::int END)`;

/** Postgres `lock_not_available`: a `NOWAIT` lock met a row another transaction holds. */
const LOCK_NOT_AVAILABLE = '55P03';

export class ConductorRunContentRetention {
  constructor(private readonly pool: Pool) {}

  /**
   * Blank up to `limit` due runs in one transaction; returns how many. Run rows are
   * locked `SKIP LOCKED`, so two replicas never sweep the same run. Their step,
   * await and response rows are then locked `NOWAIT`: the sweep never waits on a
   * row a user purge holds (ADR 0438 updates step rows in its own order), so the
   * two can never deadlock; the batch is dropped (`deferred`) and a later tick takes
   * it. A step's `personal_data_removed_at` is stamped too, so a running ADR 0417
   * sweep that read the row before cannot write a stripped result back.
   */
  async removeDue(limit: number): Promise<RemoveDueResult> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `SELECT r.id FROM conductor_runs r
           JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
          WHERE r.ended_at IS NOT NULL AND r.content_removed_at IS NULL
            AND r.status IN ('completed', 'failed', 'cancelled')
            -- The shortest retention is one day: an index-friendly floor before the per-run date.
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
        return { removed: 0, deferred: 0 };
      }
      try {
        await client.query(`SELECT 1 FROM conductor_run_steps WHERE run_id = ANY($1::uuid[]) FOR UPDATE NOWAIT`, [ids]);
        await client.query(`SELECT 1 FROM conductor_awaits WHERE run_id = ANY($1::uuid[]) FOR UPDATE NOWAIT`, [ids]);
        await client.query(
          `SELECT 1 FROM conductor_await_responses resp JOIN conductor_awaits a ON a.id = resp.await_id
            WHERE a.run_id = ANY($1::uuid[]) FOR UPDATE OF resp NOWAIT`,
          [ids],
        );
      } catch (err) {
        if ((err as { code?: string } | undefined)?.code !== LOCK_NOT_AVAILABLE) throw err;
        await client.query('ROLLBACK');
        return { removed: 0, deferred: ids.length };
      }
      await client.query(
        `UPDATE conductor_run_steps
            SET result = NULL, error_message = NULL, error_detail = NULL, discretion_labels = NULL,
                personal_data_removed_at = CASE WHEN personal_data_until IS NULL THEN NULL
                                                ELSE COALESCE(personal_data_removed_at, now()) END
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
      return { removed: ids.length, deferred: 0 };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}

/** One batch: runs blanked, and runs left for a later tick because another
 *  transaction held one of their rows. */
export interface RemoveDueResult {
  removed: number;
  deferred: number;
}

export type RunContentRetentionStore = Pick<ConductorRunContentRetention, 'removeDue'>;

/**
 * One sweep over every due run (bounded). A deferred batch ends the tick: the same
 * runs would be selected again at once, so the next tick takes them.
 */
export async function sweepRunContent(store: RunContentRetentionStore): Promise<RemoveDueResult> {
  let removed = 0;
  for (let batch = 0; batch < MAX_BATCHES_PER_TICK; batch += 1) {
    const r = await store.removeDue(BATCH_SIZE);
    removed += r.removed;
    if (r.deferred > 0) return { removed, deferred: r.deferred };
    if (r.removed < BATCH_SIZE) break;
  }
  return { removed, deferred: 0 };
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
      const { removed, deferred } = await sweepRunContent(opts.store);
      if (removed > 0) log(`[conductor] removed the content of ${String(removed)} ended run(s) past retention`);
      if (deferred > 0) {
        log(`[conductor] run-content retention deferred ${String(deferred)} run(s): rows held by another transaction, next tick retries`);
      }
    } catch (err) {
      log(`[conductor] run-content retention sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? DEFAULT_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  return { stop: () => clearInterval(timer) };
}
