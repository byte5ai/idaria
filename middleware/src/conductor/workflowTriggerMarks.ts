import type { Pool } from 'pg';

/**
 * #2669 / ADR 0435 — the evaluation marks on a SOURCE run (conductor migration 0020).
 *
 * The follow-ups of a run that ended `completed` or `failed` are evaluated once:
 * whoever evaluates first claims the run (`follow_ups_claimed_at`), evaluates, and marks
 * it done (`follow_ups_evaluated_at`). The inline `notifyRunEnded` hook and the
 * reconciliation pass both go through the claim, so a double hook call or a pass racing
 * the hook evaluates once. A claim that is never marked done (the process died in
 * between, or a target failed unexpectedly) goes stale and is taken over by the pass.
 */
export interface WorkflowTriggerEvaluationMarks {
  /** Claim the evaluation of `runId`; false when it is done or claimed by someone else
   *  within the last `staleMs`. */
  claim(runId: string, staleMs: number): Promise<boolean>;
  /** The evaluation of `runId` is done. */
  markEvaluated(runId: string): Promise<void>;
  /** Runs that ended `completed`/`failed` within the last `windowMs` (but not within the
   *  last `graceMs`, which the inline hook still owns) and still owe their evaluation. */
  listOwed(opts: { windowMs: number; graceMs: number; staleMs: number; limit: number }): Promise<string[]>;
}

const MAX_OWED_PER_PASS = 200;

export class PgWorkflowTriggerEvaluationMarks implements WorkflowTriggerEvaluationMarks {
  constructor(private readonly pool: Pool) {}

  async claim(runId: string, staleMs: number): Promise<boolean> {
    const r = await this.pool.query(
      `UPDATE conductor_runs
          SET follow_ups_claimed_at = now()
        WHERE id = $1
          AND status IN ('completed', 'failed')
          AND follow_ups_evaluated_at IS NULL
          AND (follow_ups_claimed_at IS NULL
               OR follow_ups_claimed_at < now() - make_interval(secs => $2::double precision / 1000))`,
      [runId, staleMs],
    );
    return (r.rowCount ?? 0) > 0;
  }

  async markEvaluated(runId: string): Promise<void> {
    await this.pool.query('UPDATE conductor_runs SET follow_ups_evaluated_at = now() WHERE id = $1', [runId]);
  }

  async listOwed(opts: { windowMs: number; graceMs: number; staleMs: number; limit: number }): Promise<string[]> {
    const limit = Math.min(Math.max(1, Math.trunc(opts.limit)), MAX_OWED_PER_PASS);
    const r = await this.pool.query<{ id: string }>(
      `SELECT id FROM conductor_runs
        WHERE status IN ('completed', 'failed')
          AND follow_ups_evaluated_at IS NULL
          AND ended_at >= now() - make_interval(secs => $1::double precision / 1000)
          AND ended_at <  now() - make_interval(secs => $2::double precision / 1000)
          AND (follow_ups_claimed_at IS NULL
               OR follow_ups_claimed_at < now() - make_interval(secs => $3::double precision / 1000))
        ORDER BY ended_at ASC
        LIMIT $4`,
      [opts.windowMs, opts.graceMs, opts.staleMs, limit],
    );
    return r.rows.map((row) => row.id);
  }
}
