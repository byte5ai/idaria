import type { PoolClient } from 'pg';

/**
 * ADR 0435 — what the `workflow` trigger reads from the stored runs, inside the
 * transaction that would create a follow-up (`ConductorRunStore.create({ admit })`).
 *
 * At most one follow-up per (source run, target) is held by a transaction-scoped
 * advisory lock plus a lookup of an existing follow-up by `trigger_source->>'sourceRunId'`;
 * the unique key of conductor migration 0020 is the second line behind it. The rate is
 * counted from the stored runs. Both reads use the partial indexes of migration 0020
 * (`WHERE trigger_kind = 'workflow'`). Transaction-scoped locks only — the database is
 * pooled (no session state).
 */
export interface WorkflowTriggerLedger {
  /** Serialize evaluations of one (source run, target workflow), and the starts of one
   *  (source workflow, target workflow) pair for the rate bound. Released at COMMIT/ROLLBACK. */
  lock(client: PoolClient, key: WorkflowTriggerLockKey): Promise<void>;
  /** A run of `targetWorkflowId` that this source run already started. */
  hasFollowUp(client: PoolClient, sourceRunId: string, targetWorkflowId: string): Promise<boolean>;
  /** Follow-ups `sourceWorkflowId` started on `targetWorkflowId` within the last `windowMs`. */
  countRecentStarts(client: PoolClient, sourceWorkflowId: string, targetWorkflowId: string, windowMs: number): Promise<number>;
}

export interface WorkflowTriggerLockKey {
  sourceRunId: string;
  sourceWorkflowId: string;
  targetWorkflowId: string;
}

/** One namespace for the advisory-lock keys, so they cannot meet another feature's. */
const LOCK_NAMESPACE = 'conductor.workflow-trigger';

/**
 * Locks are taken pair first, then run, always in that order — two evaluations can
 * never hold them crosswise. The pair lock is what makes the rate count exact under
 * concurrent ends of different source runs; the run lock is ADR 0435's at-most-once.
 */
async function lock(client: PoolClient, key: WorkflowTriggerLockKey): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `${LOCK_NAMESPACE}:pair:${key.sourceWorkflowId}:${key.targetWorkflowId}`,
  ]);
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `${LOCK_NAMESPACE}:run:${key.sourceRunId}:${key.targetWorkflowId}`,
  ]);
}

async function hasFollowUp(client: PoolClient, sourceRunId: string, targetWorkflowId: string): Promise<boolean> {
  const { rows } = await client.query(
    `SELECT 1 FROM conductor_runs r
       JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
      WHERE v.workflow_id = $2
        AND r.trigger_kind = 'workflow'
        AND r.trigger_source->>'sourceRunId' = $1
      LIMIT 1`,
    [sourceRunId, targetWorkflowId],
  );
  return rows.length > 0;
}

async function countRecentStarts(
  client: PoolClient,
  sourceWorkflowId: string,
  targetWorkflowId: string,
  windowMs: number,
): Promise<number> {
  // clock_timestamp(), not now(): now() is the transaction's start, which sits before
  // the lock wait — a start committed while we waited must still count.
  const { rows } = await client.query<{ count: string }>(
    `SELECT count(*) AS count FROM conductor_runs r
       JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
      WHERE v.workflow_id = $2
        AND r.trigger_kind = 'workflow'
        AND r.trigger_source->>'sourceWorkflowId' = $1
        AND r.started_at > clock_timestamp() - make_interval(secs => $3::double precision / 1000)`,
    [sourceWorkflowId, targetWorkflowId, windowMs],
  );
  return Number(rows[0]?.count ?? 0);
}

export const pgWorkflowTriggerLedger: WorkflowTriggerLedger = { lock, hasFollowUp, countRecentStarts };
