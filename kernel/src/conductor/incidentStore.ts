import type { Pool } from 'pg';

import {
  asRunErrorCode,
  runErrorCategory,
  type ConductorRunError,
  type ConductorRunErrorCategory,
  type ConductorRunErrorCode,
} from './runError.js';
import type { RunTriggerKind } from './runStore.js';
import type { Transaction } from '../platform/transaction.js';
import { parseMcpActionId } from './mcpActionId.js';

/**
 * ADR 0419 — the open incident of a workflow: an unattended run (or a scheduled
 * start) failed and no clean run has happened since. Persisted in
 * `conductor_workflow_incidents` (conductor migration 0017); this is the shape
 * the administrator routes hand to the UI.
 */
export interface ConductorWorkflowIncident {
  id: string;
  workflowId: string;
  workflowSlug: string;
  workflowName: string;
  openedAt: Date;
  lastFailedAt: Date;
  failureCount: number;
  /** Null when a scheduled start failed before a run existed. */
  lastRunId: string | null;
  triggerKind: RunTriggerKind;
  /** The step that failed; null for a failed start. */
  stepId: string | null;
  /** The action that step ran (`mcp:<serverId>:<tool>` or a plugin action id), if any. */
  actionId: string | null;
  /** The MCP server behind `actionId`, so the UI can link "reconnect" straight to it. */
  mcpServerId: string | null;
  error: {
    /** Null when the stored code is not in this build's vocabulary. */
    code: ConductorRunErrorCode | null;
    /** Derived from the code when read; `internal` for an unknown code. */
    category: ConductorRunErrorCategory;
    /** Redacted and truncated at the source (`runError.ts`). */
    message: string | null;
  };
  acknowledgedAt: Date | null;
  /** `users.id` of the administrator who acknowledged it. */
  acknowledgedBy: string | null;
}

export interface IncidentFailureInput {
  workflowId: string;
  runId: string | null;
  triggerKind: RunTriggerKind;
  stepId?: string | null;
  actionId?: string | null;
  error: ConductorRunError;
  /** When the run ended; absent = now on the database clock (a failed start). */
  failedAt?: Date | null;
}

interface IncidentRow {
  id: string;
  workflow_id: string;
  slug: string;
  name: string;
  opened_at: Date;
  last_failed_at: Date;
  failure_count: number;
  last_run_id: string | null;
  trigger_kind: RunTriggerKind;
  step_id: string | null;
  action_id: string | null;
  error_code: string;
  error_message: string | null;
  acknowledged_at: Date | null;
  acknowledged_by: string | null;
}

const SELECT_OPEN = `
  SELECT i.id, i.workflow_id, w.slug, w.name, i.opened_at, i.last_failed_at, i.failure_count,
         i.last_run_id, i.trigger_kind, i.step_id, i.action_id, i.error_code, i.error_message,
         i.acknowledged_at, i.acknowledged_by
    FROM conductor_workflow_incidents i
    JOIN conductor_workflows w ON w.id = i.workflow_id
   WHERE i.resolved_at IS NULL
     AND w.origin = 'manual' AND w.reaped_at IS NULL`;

function toIncident(r: IncidentRow): ConductorWorkflowIncident {
  const code = asRunErrorCode(r.error_code);
  return {
    id: r.id,
    workflowId: r.workflow_id,
    workflowSlug: r.slug,
    workflowName: r.name,
    openedAt: r.opened_at,
    lastFailedAt: r.last_failed_at,
    failureCount: r.failure_count,
    lastRunId: r.last_run_id,
    triggerKind: r.trigger_kind,
    stepId: r.step_id,
    actionId: r.action_id,
    mcpServerId: r.action_id ? (parseMcpActionId(r.action_id)?.serverId ?? null) : null,
    error: { code, category: code ? runErrorCategory(code) : 'internal', message: r.error_message },
    acknowledgedAt: r.acknowledged_at,
    acknowledgedBy: r.acknowledged_by,
  };
}

export class ConductorIncidentStore {
  constructor(private readonly pool: Pool) {}

  /**
   * Open the workflow's incident, or update the open one.
   *
   * The run-ended hook is at-least-once (ADR 0128), so a report may arrive
   * again, also late:
   *   - the same run reported again neither counts twice nor re-arms an
   *     acknowledgement;
   *   - a report OLDER than the incident's last failure changes nothing (it
   *     would otherwise count again and put an earlier cause back);
   *   - a report for a run the workflow's history already holds, or one that
   *     failed before the resolving run STARTED, opens nothing new. That is the
   *     point `resolve` compares with (ADR 0419): a failure after it would have
   *     kept the incident open, so a late report of a run that ran in parallel
   *     to the resolving one reopens it (#2701). Without the resolving run's
   *     row the incident's `resolved_at` stands in.
   * `failedAt` absent = the database clock (a failed start), so it compares
   * with `started_at` of the run that later resolves it on one clock.
   */
  async recordFailure(input: IncidentFailureInput): Promise<void> {
    await this.pool.query(
      `INSERT INTO conductor_workflow_incidents
         (workflow_id, opened_at, last_failed_at, last_run_id, trigger_kind, error_code, error_message, step_id, action_id)
       SELECT $1, f.at, f.at, $3, $4, $5, $6, $7, $8
         FROM (SELECT COALESCE($2::timestamptz, now()) AS at) f
        WHERE NOT EXISTS (
          SELECT 1 FROM conductor_workflow_incidents r
            LEFT JOIN conductor_runs rr ON rr.id = r.resolved_by_run_id
           WHERE r.workflow_id = $1 AND r.resolved_at IS NOT NULL
             AND ((r.last_run_id IS NOT NULL AND r.last_run_id = $3::uuid)
               OR COALESCE(rr.started_at, r.resolved_at) >= f.at))
       ON CONFLICT (workflow_id) WHERE resolved_at IS NULL DO UPDATE SET
         failure_count = conductor_workflow_incidents.failure_count
           + CASE WHEN EXCLUDED.last_run_id IS NOT NULL
                   AND EXCLUDED.last_run_id IS NOT DISTINCT FROM conductor_workflow_incidents.last_run_id
                  THEN 0 ELSE 1 END,
         acknowledged_at = CASE WHEN EXCLUDED.last_run_id IS NOT NULL
                   AND EXCLUDED.last_run_id IS NOT DISTINCT FROM conductor_workflow_incidents.last_run_id
                  THEN conductor_workflow_incidents.acknowledged_at ELSE NULL END,
         acknowledged_by = CASE WHEN EXCLUDED.last_run_id IS NOT NULL
                   AND EXCLUDED.last_run_id IS NOT DISTINCT FROM conductor_workflow_incidents.last_run_id
                  THEN conductor_workflow_incidents.acknowledged_by ELSE NULL END,
         last_failed_at = EXCLUDED.last_failed_at,
         last_run_id = EXCLUDED.last_run_id,
         trigger_kind = EXCLUDED.trigger_kind,
         step_id = EXCLUDED.step_id,
         action_id = EXCLUDED.action_id,
         error_code = EXCLUDED.error_code,
         error_message = EXCLUDED.error_message
       WHERE EXCLUDED.last_failed_at >= conductor_workflow_incidents.last_failed_at`,
      [
        input.workflowId,
        input.failedAt ?? null,
        input.runId,
        input.triggerKind,
        input.error.code,
        input.error.message,
        input.stepId ?? null,
        input.actionId ?? null,
      ],
    );
  }

  /**
   * Close the open incident after a clean run — only one that STARTED after the
   * last failure: a run already under way when the service broke proves nothing
   * about the fix. Returns whether an incident was closed.
   */
  async resolve(workflowId: string, runId: string, runStartedAt: Date): Promise<boolean> {
    const r = await this.pool.query(
      `UPDATE conductor_workflow_incidents
          SET resolved_at = now(), resolved_by_run_id = $2
        WHERE workflow_id = $1 AND resolved_at IS NULL AND last_failed_at <= $3`,
      [workflowId, runId, runStartedAt],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Mark the open incident as seen. `by` is the administrator's `users.id` (the
   * admin audit's actor, ADR 0100), null when the session has none. Returns
   * the incident, or null when the workflow has none.
   */
  async acknowledge(
    workflowId: string,
    by: string | null,
    tx?: Transaction,
  ): Promise<ConductorWorkflowIncident | null> {
    const r = await (tx?.db ?? this.pool).query<{ id: string }>(
      `UPDATE conductor_workflow_incidents
          SET acknowledged_at = now(), acknowledged_by = $2::uuid
        WHERE workflow_id = $1 AND resolved_at IS NULL
        RETURNING id`,
      [workflowId, by],
    );
    if (!r.rows[0]) return null;
    return this.getOpen(workflowId, tx);
  }

  async getOpen(workflowId: string, tx?: Transaction): Promise<ConductorWorkflowIncident | null> {
    const r = await (tx?.db ?? this.pool).query<IncidentRow>(`${SELECT_OPEN} AND i.workflow_id = $1`, [workflowId]);
    return r.rows[0] ? toIncident(r.rows[0]) : null;
  }

  /**
   * ADR 0419 — delete incidents resolved more than `days` ago. An open
   * incident is never deleted, however old. Returns the number removed.
   */
  async deleteResolvedOlderThan(days: number): Promise<number> {
    const r = await this.pool.query(
      `DELETE FROM conductor_workflow_incidents
        WHERE resolved_at IS NOT NULL AND resolved_at < now() - make_interval(days => $1::int)`,
      [days],
    );
    return r.rowCount ?? 0;
  }

  /** Every open incident of a library workflow, newest failure first. */
  async listOpen(): Promise<ConductorWorkflowIncident[]> {
    const r = await this.pool.query<IncidentRow>(`${SELECT_OPEN} ORDER BY i.last_failed_at DESC`);
    return r.rows.map(toIncident);
  }

  /**
   * The step a run failed at, with its cause and action. For a FAILED run the
   * latest step error is the one that ended it. For a COMPLETED run
   * (`recoveredOnly`) it is the latest error outside the `human` category: an
   * unanswered approval that took its deadline path is the workflow working as
   * designed, while a failed action that took its fallback still needs the
   * administrator. Since ADR 0419 only a failed action leaves such a row on a
   * completed run.
   */
  async latestStepFailure(runId: string, opts: { recoveredOnly: boolean }): Promise<StepFailure | null> {
    const r = await this.pool.query<{
      step_id: string;
      error_code: string;
      error_message: string | null;
      action_ref: string | null;
    }>(
      `SELECT step_id, error_code, error_message,
              CASE WHEN jsonb_typeof(error_detail) = 'object' AND error_detail->>'stepKind' = 'action'
                   THEN error_detail->>'ref' END AS action_ref
         FROM conductor_run_steps
        WHERE run_id = $1 AND error_code IS NOT NULL
        ORDER BY seq DESC`,
      [runId],
    );
    for (const row of r.rows) {
      const code = asRunErrorCode(row.error_code);
      if (opts.recoveredOnly && (!code || runErrorCategory(code) === 'human')) continue;
      return {
        stepId: row.step_id,
        actionId: row.action_ref,
        error: { code: code ?? 'effect_threw', message: row.error_message },
      };
    }
    return null;
  }
}

export interface StepFailure {
  stepId: string;
  actionId: string | null;
  error: ConductorRunError;
}

/** ADR 0419 — how long a resolved incident is kept. */
export const RESOLVED_INCIDENT_RETENTION_DAYS = 90;

/**
 * Sweep resolved incidents past {@link RESOLVED_INCIDENT_RETENTION_DAYS}, at
 * start and every `intervalMs` (default 6 h, like the webhook retention).
 * A failed sweep is logged and tried again on the next tick.
 */
export function startIncidentRetention(opts: {
  store: Pick<ConductorIncidentStore, 'deleteResolvedOlderThan'>;
  days?: number;
  intervalMs?: number;
  log?: (msg: string) => void;
}): { stop: () => void } {
  const days = opts.days ?? RESOLVED_INCIDENT_RETENTION_DAYS;
  const log = opts.log ?? ((): void => undefined);
  const tick = async (): Promise<void> => {
    try {
      const deleted = await opts.store.deleteResolvedOlderThan(days);
      if (deleted > 0) log(`[conductor] incident retention deleted ${String(deleted)} resolved incident(s) past ${String(days)}d`);
    } catch (err) {
      log(`[conductor] incident retention sweep failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  const timer = setInterval(() => void tick(), opts.intervalMs ?? 6 * 60 * 60 * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  void tick();
  return { stop: () => clearInterval(timer) };
}
