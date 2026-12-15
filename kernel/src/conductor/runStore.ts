import { createHash } from 'node:crypto';

import type { Pool, PoolClient } from 'pg';
import { DEFAULT_PERSONAL_DATA_RETENTION_DAYS, type JsonObject, type JsonValue } from '@idaria/conductor-core';
import type { WorkflowActionResult } from '@idaria/plugin-api';
import type { DiscretionLabel, LabelSet } from '@idaria/orchestrator';

import { asRunErrorCode, type ConductorRunError, type ConductorRunErrorCode } from './runError.js';
import type { StoredActionResult } from './typedActionResult.js';
import { growRunLabels, readRunLabels, storableRunLabels } from './runDiscretion.js';
import type { Queryable, Transaction } from '../platform/transaction.js';

export type RunStatus = 'running' | 'waiting' | 'completed' | 'failed' | 'cancelled';
/**
 * How ONE run was started (`conductor_runs.trigger_kind`). Not the declared trigger
 * kind of a graph (`DeclaredTriggerKind` in `@idaria/conductor-core`), ADR 0435:
 *   - `agent` is written by `ephemeralRunService.ts` for a run an agent started from a
 *     curated pattern (ADR 0129) and stays valid, although a graph may no longer
 *     DECLARE an `agent` trigger;
 *   - `workflow` is a follow-up started by the end of another run (ADR 0435);
 *   - `channel` is never written; it stays so an old row still reads.
 */
export type RunTriggerKind = 'manual' | 'cron' | 'channel' | 'agent' | 'webhook' | 'workflow' | 'event';

/**
 * #1710 — the ONE definition of an active run (still driven, or still waiting on
 * a human). `ConductorRunStore.listForWorkflow` and
 * `ConductorWorkflowStore.hasActiveRuns` must agree on it: the run history is the
 * only UI path to the cancel button that clears the delete guard, and those two
 * queries disagreeing is what made a waiting run uncancellable.
 */
export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = ['running', 'waiting'];
/** `ACTIVE_RUN_STATUSES` as a SQL literal list, for `status IN (...)`. */
export const ACTIVE_RUN_STATUS_SQL = ACTIVE_RUN_STATUSES.map((s) => `'${s}'`).join(', ');

/**
 * Thrown when a step/park write is fenced out because the run's lease (`claimed_by`) no
 * longer matches the driver's token — i.e. a resume worker has taken the run over. The
 * superseded driver catches this and stops, so a run is never driven by two owners at once.
 */
export class RunLeaseLostError extends Error {
  constructor(runId: string) {
    super(`run '${runId}' lease lost (claimed by another worker)`);
    this.name = 'RunLeaseLostError';
  }
}

/**
 * ADR 0435 — a guard `create` runs inside the INSERT's transaction, before the row is
 * written. It returns null to admit the run or a reason to refuse it; the transaction
 * then rolls back and `create` throws {@link RunAdmissionRefusedError}. The guard takes
 * transaction-scoped locks only (the database is pooled, no session state).
 */
export type RunAdmission = (client: PoolClient) => Promise<string | null>;

/** ADR 0435 — the admission guard of `create` refused the run; no row was written. */
export class RunAdmissionRefusedError extends Error {
  constructor(readonly reason: string) {
    super(`run start refused: ${reason}`);
    this.name = 'RunAdmissionRefusedError';
  }
}

export interface ConductorRun {
  id: string;
  workflowVersionId: string;
  status: RunStatus;
  currentStepId: string | null;
  context: JsonObject;
  triggerKind: RunTriggerKind;
  triggerSource: JsonValue | null;
  startedAt: Date;
  endedAt: Date | null;
  /** #759 — set when an administrator requested a cancel; the driver honours it at
   *  the next step boundary. DELIBERATELY never cleared: the persisted flag is
   *  the load-bearing backstop for every cancel race (park, expire, resume) —
   *  whoever re-drives a flagged run cancels it at the first boundary. */
  cancelRequestedBy: string | null;
  cancelRequestedAt: Date | null;
  /** #1699 — cause of a terminal failure, copied from the step that failed so the
   *  run LIST (which carries no steps) can name it. Null on a run that never
   *  failed, and on one that failed before 0013 — "cause not recorded", never a
   *  guess. */
  errorCode: ConductorRunErrorCode | null;
  errorMessage: string | null;
  /**
   * ADR 0438 — the run's discretion label set (conductor migration 0021).
   * `null` = a run from before the migration: no label record, the rules in
   * force before apply. A stored set that cannot be read is a label nobody
   * may read (fail closed).
   */
  discretionLabels: LabelSet | null;
  /**
   * ADR 0443 — when the retention sweep blanked this ended run's content (context,
   * error texts, labels, step results, human-step texts and answers). Null = not
   * swept; absent on runs not read from the store. A swept run's `null` labels do
   * not mean "a run from before ADR 0438": it holds nothing a label would guard.
   */
  contentRemovedAt?: Date | null;
}

/**
 * #1710 — a run row plus the NUMBER of the workflow version it ran: the history
 * spans every version, and `workflowVersionId` alone is an opaque uuid.
 */
export interface ConductorRunListEntry extends ConductorRun {
  workflowVersion: number;
}

export interface ConductorRunStep {
  id: string;
  runId: string;
  stepId: string;
  seq: number;
  actor: JsonValue | null;
  postconditionOutcome: string | null;
  transitionTaken: string | null;
  startedAt: Date;
  endedAt: Date | null;
  /** #1699 — why this step did not complete normally. Also set on a step the run
   *  RECOVERED from (a human step skipped for want of a holder, an await that
   *  timed out into its fallback): the run ends `completed` and the administrator
   *  still needs to see it. */
  errorCode: ConductorRunErrorCode | null;
  errorMessage: string | null;
  errorDetail: JsonValue | null;
  /** ADR 0417 — overview of the step's typed action result (no positions); null
   *  for every other step. Positions are read with `typedResultsForRun`. */
  result?: RunStepResultOverview | null;
}

/** ADR 0417 — what the run trace shows of a typed action result. */
export interface RunStepResultOverview {
  kind: string;
  mode: 'report' | 'live' | null;
  summary: JsonValue;
  itemCount: number;
  messageCount: number;
  personalDataUntil: Date | null;
  personalDataRemovedAt: Date | null;
}

/** ADR 0417 — one stored typed action result of a run, positions included. */
export interface RunStepTypedResult {
  /** `conductor_run_steps.id`. */
  id: string;
  stepId: string;
  seq: number;
  kind: string;
  data: WorkflowActionResult;
  personalDataUntil: Date | null;
  personalDataRemovedAt: Date | null;
}

interface RunRow {
  id: string;
  workflow_version_id: string;
  status: RunStatus;
  current_step_id: string | null;
  context: JsonObject;
  trigger_kind: RunTriggerKind;
  trigger_source: JsonValue | null;
  started_at: Date;
  ended_at: Date | null;
  cancel_requested_by: string | null;
  cancel_requested_at: Date | null;
  error_code: string | null;
  error_message: string | null;
  discretion_labels: unknown;
  content_removed_at: Date | null;
}

interface StepRow {
  id: string;
  run_id: string;
  step_id: string;
  seq: number;
  actor: JsonValue | null;
  postcondition_outcome: string | null;
  transition_taken: string | null;
  started_at: Date;
  ended_at: Date | null;
  error_code: string | null;
  error_message: string | null;
  error_detail: JsonValue | null;
  /** Present only when read with `STEP_COLS_WITH_RESULT`. */
  result_overview?: {
    kind: string;
    mode: 'report' | 'live' | null;
    summary: JsonValue;
    itemCount: number;
    messageCount: number;
  } | null;
  personal_data_until?: Date | null;
  personal_data_removed_at?: Date | null;
}

function toRun(r: RunRow): ConductorRun {
  return {
    id: r.id,
    workflowVersionId: r.workflow_version_id,
    status: r.status,
    currentStepId: r.current_step_id,
    context: r.context,
    triggerKind: r.trigger_kind,
    triggerSource: r.trigger_source,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    cancelRequestedBy: r.cancel_requested_by,
    cancelRequestedAt: r.cancel_requested_at,
    // Validated against the closed vocabulary, not passed through: a code this
    // build cannot interpret must read like a pre-0013 row. The message is kept
    // either way — it was redacted and truncated on the way in.
    errorCode: asRunErrorCode(r.error_code),
    errorMessage: r.error_message,
    discretionLabels: readRunLabels(r.discretion_labels),
    contentRemovedAt: r.content_removed_at,
  };
}

/** A run row joined to its version number. pg returns INT as a number, but the
 *  driver's type parsing is configurable — hence `number | string` + `Number()`. */
type RunListRow = RunRow & { workflow_version: number | string };

function toRunListEntry(r: RunListRow): ConductorRunListEntry {
  return { ...toRun(r), workflowVersion: Number(r.workflow_version) };
}

function toStep(r: StepRow): ConductorRunStep {
  return {
    id: r.id,
    runId: r.run_id,
    stepId: r.step_id,
    seq: r.seq,
    actor: r.actor,
    postconditionOutcome: r.postcondition_outcome,
    transitionTaken: r.transition_taken,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    errorCode: asRunErrorCode(r.error_code),
    errorMessage: r.error_message,
    errorDetail: r.error_detail,
    ...(r.result_overview === undefined
      ? {}
      : {
          result: r.result_overview
            ? {
                ...r.result_overview,
                personalDataUntil: r.personal_data_until ?? null,
                personalDataRemovedAt: r.personal_data_removed_at ?? null,
              }
            : null,
        }),
  };
}

// #2640 — `is_dry_run` is not read: no path ever created a dry run (a preview
// stores nothing, ADR 0043). Conductor migration 0020 rebuilt its partial indexes
// without it; a later migration drops the column (kept one release for rollback).
const RUN_COL_NAMES = [
  'id', 'workflow_version_id', 'status', 'current_step_id', 'context', 'trigger_kind', 'trigger_source',
  'started_at', 'ended_at', 'cancel_requested_by', 'cancel_requested_at', 'error_code', 'error_message',
  'discretion_labels', 'content_removed_at',
] as const;
const RUN_COLS = RUN_COL_NAMES.join(', ');
/** `RUN_COLS` qualified for the joined workflow-wide listing — same source of
 *  truth, so the two column lists can never drift apart. */
const RUN_COLS_JOINED = RUN_COL_NAMES.map((c) => `r.${c}`).join(', ');
/** Page size of the workflow-wide history. Active runs sort first, so the window
 *  can never hide a run that still needs an administrator (#1710). */
const RUN_HISTORY_LIMIT = 50;
/** A jsonb array expression, `[]` for SQL NULL, JSON null or any non-array value
 *  (`jsonb_array_length` / `jsonb_array_elements` raise on those). */
function jsonArray(expr: string): string {
  return `(CASE WHEN jsonb_typeof(${expr}) = 'array' THEN ${expr} ELSE '[]'::jsonb END)`;
}

/** ADR 0417 — the run trace carries the counts of a typed result, never its
 *  positions: built in SQL so a 2000-position step is not shipped to read a number. */
const RESULT_OVERVIEW_SQL = `CASE WHEN result IS NULL THEN NULL ELSE jsonb_build_object(
    'kind', result->>'kind',
    'mode', result->'data'->'mode',
    'summary', COALESCE(result->'data'->'summary', '[]'::jsonb),
    'itemCount', jsonb_array_length(${jsonArray("result->'data'->'items'")}),
    'messageCount', jsonb_array_length(${jsonArray("result->'data'->'messages'")})
  ) END`;
const STEP_COLS = `id, run_id, step_id, seq, actor, postcondition_outcome, transition_taken, started_at, ended_at, error_code, error_message, error_detail`;
/** ADR 0417 — the trace's columns plus the typed-result overview. Opt-in: the
 *  executor reads `stepsForRun` to count steps and must not detoast every result. */
const STEP_COLS_WITH_RESULT = `${STEP_COLS}, personal_data_until, personal_data_removed_at,
  ${RESULT_OVERVIEW_SQL} AS result_overview`;

/** ADR 0438 — a stored label set (`discretion_labels`) naming `$1` as a reader. */
const LABEL_READER_MATCH = `jsonb_typeof(discretion_labels) = 'array'
  AND discretion_labels @> jsonb_build_array(jsonb_build_object('readers', jsonb_build_object('ids', jsonb_build_array($1::text))))`;

/** The person's own context (`owner:<id>`, a turn without a channel). */
const OWNER_CONTEXT_MATCH = `jsonb_typeof(discretion_labels) = 'array'
  AND discretion_labels @> jsonb_build_array(jsonb_build_object('kind', 'context', 'key', 'owner:' || $1::text))`;

/**
 * ADR 0438 — the stored set with `$1` removed from every `set` reader list, order kept.
 * The person's own context label names them in its key; it becomes the unreadable
 * context label (unknown readers), which is never wider than what it replaces.
 */
const WITHOUT_READER_SQL = `(SELECT jsonb_agg(
    CASE WHEN l->>'kind' = 'context' AND l->>'key' = 'owner:' || $1::text
         THEN jsonb_build_object('kind', 'context', 'key', 'unreadable', 'readers', jsonb_build_object('kind', 'unknown'))
         WHEN jsonb_typeof(l->'readers'->'ids') = 'array'
         THEN jsonb_set(l, '{readers,ids}', COALESCE(
           (SELECT jsonb_agg(i ORDER BY o) FROM jsonb_array_elements(l->'readers'->'ids') WITH ORDINALITY AS r(i, o)
             WHERE i <> to_jsonb($1::text)), '[]'::jsonb))
         ELSE l END ORDER BY ord)
   FROM jsonb_array_elements(discretion_labels) WITH ORDINALITY AS e(l, ord))`;

/** A row whose labels name the person: as a reader, or by their own context. */
const LABEL_MATCH = `((${LABEL_READER_MATCH}) OR (${OWNER_CONTEXT_MATCH}))`;

/** A step whose recorded refusal names the person's own context label id. */
const VIOLATION_MATCH = `error_code = 'discretion_refused' AND strpos(error_detail::text, 'owner:' || $1::text) > 0`;

/** How long a purge marker filters the additions of steps that were running. */
const LABEL_PURGE_MARKER_DAYS = 30;

const OWNER_KEY_PREFIX = 'owner:';

/** The hash a purge marker keeps instead of the user id. */
function userHash(userId: string): string {
  return createHash('sha256').update(userId).digest('hex');
}

/** The user ids a label set names: readers and the owner of an own context. */
function namedUserIds(set: LabelSet): string[] {
  const ids = new Set<string>();
  for (const label of set.labels) {
    if (label.kind !== 'context') continue;
    if (label.readers.kind === 'set') label.readers.ids.forEach((id) => ids.add(id));
    if (label.key.startsWith(OWNER_KEY_PREFIX)) ids.add(label.key.slice(OWNER_KEY_PREFIX.length));
  }
  return [...ids];
}

/** `set` without the purged persons, as the purge leaves a stored set. */
function withoutPurged(set: LabelSet, purged: ReadonlySet<string>): LabelSet {
  if (purged.size === 0) return set;
  const labels = set.labels.map((label): DiscretionLabel => {
    if (label.kind !== 'context') return label;
    if (label.key.startsWith(OWNER_KEY_PREFIX) && purged.has(label.key.slice(OWNER_KEY_PREFIX.length))) {
      return { kind: 'context', key: 'unreadable', readers: { kind: 'unknown' } };
    }
    return label.readers.kind === 'set'
      ? { ...label, readers: { kind: 'set', ids: label.readers.ids.filter((id) => !purged.has(id)) } }
      : label;
  });
  return { labels };
}

/** Persistence for runs + their durable per-step record (resume checkpoint + audit trace). */
export class ConductorRunStore {
  constructor(private readonly pool: Pool) {}

  async create(input: {
    workflowVersionId: string;
    entryStepId: string;
    context: JsonObject;
    triggerKind: RunTriggerKind;
    triggerSource?: JsonValue | null;
    /** Lease token of the in-process driver — fences this run's step writes (see RunLeaseLostError). */
    claimedBy: string;
    /** ADR 0435 — checked in the INSERT's transaction; a refusal writes nothing. */
    admit?: RunAdmission;
    /** ADR 0438 — the label set the run starts with. Every new run has one (empty
     *  when nothing labelled started it); only rows from before 0021 have none. */
    discretionLabels: LabelSet;
  }): Promise<ConductorRun> {
    const insert = async (q: Pick<Pool, 'query'> | PoolClient): Promise<ConductorRun> => {
      const r = await q.query<RunRow>(
        // claimed_by/claimed_at set now: this run is driven in-process immediately, so the
        // resume worker must neither treat it as orphaned nor steal it during its first step.
        `INSERT INTO conductor_runs
           (workflow_version_id, status, current_step_id, context, trigger_kind, trigger_source, claimed_by, claimed_at,
            discretion_labels)
         VALUES ($1, 'running', $2, $3::jsonb, $4, $5::jsonb, $6, now(), $7::jsonb)
         RETURNING ${RUN_COLS}`,
        [
          input.workflowVersionId,
          input.entryStepId,
          JSON.stringify(input.context),
          input.triggerKind,
          input.triggerSource === undefined ? null : JSON.stringify(input.triggerSource),
          input.claimedBy,
          JSON.stringify(storableRunLabels(input.discretionLabels)),
        ],
      );
      return toRun(r.rows[0]!);
    };
    if (!input.admit) return insert(this.pool);

    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const refusal = await input.admit(client);
      if (refusal !== null) {
        await client.query('ROLLBACK');
        throw new RunAdmissionRefusedError(refusal);
      }
      const run = await insert(client);
      await client.query('COMMIT');
      return run;
    } catch (err) {
      if (!(err instanceof RunAdmissionRefusedError)) await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Take over a run's lease (used by the human-response / deadline paths, which resume a
   * 'waiting' run that no driver currently owns). Unconditional: the resuming caller becomes
   * the authoritative owner; its subsequent step writes are then fenced on this token.
   */
  async acquireLease(runId: string, claimedBy: string, tx?: Transaction): Promise<void> {
    await (tx?.db ?? this.pool).query(
      `UPDATE conductor_runs SET claimed_by = $2, claimed_at = now() WHERE id = $1`,
      [runId, claimedBy],
    );
  }

  /**
   * Lock the run row for a step that will go on to change it. Every step that
   * touches a run and one of its awaits takes this lock first: a cancel
   * updates the run before it closes the awaits, so an answer that locked its
   * await first and the run second would deadlock against it.
   */
  async lockForStep(runId: string, tx: Transaction): Promise<void> {
    await tx.db.query('SELECT 1 FROM conductor_runs WHERE id = $1 FOR UPDATE', [runId]);
  }

  /**
   * The same lock without the wait: `false` when another step holds the run row
   * (or the run is gone). For a poll that comes round again and must not stand
   * behind one run while it has others to serve.
   */
  async tryLockForStep(runId: string, tx: Transaction): Promise<boolean> {
    const r = await tx.db.query('SELECT 1 FROM conductor_runs WHERE id = $1 FOR UPDATE SKIP LOCKED', [runId]);
    return (r.rowCount ?? 0) > 0;
  }

  async get(runId: string, tx?: Transaction): Promise<ConductorRun | null> {
    const r = await (tx?.db ?? this.pool).query<RunRow>(`SELECT ${RUN_COLS} FROM conductor_runs WHERE id = $1`, [runId]);
    return r.rows[0] ? toRun(r.rows[0]) : null;
  }

  async listForVersion(workflowVersionId: string, limit = 50): Promise<ConductorRun[]> {
    const safe = Math.min(Math.max(1, Math.trunc(limit)), 200);
    const r = await this.pool.query<RunRow>(
      `SELECT ${RUN_COLS} FROM conductor_runs WHERE workflow_version_id = $1 ORDER BY started_at DESC LIMIT $2`,
      [workflowVersionId, safe],
    );
    return r.rows.map(toRun);
  }

  /**
   * #1710 — every run of a workflow, across all of its versions: active runs
   * first, then newest first. Filtering to the ACTIVE version emptied the
   * history on every re-publish, and with it went the cancel button of a run
   * still waiting on an older version — the one thing that clears the
   * `has_active_runs` guard on DELETE /:slug. Hence `ACTIVE_RUN_STATUSES`,
   * shared with `hasActiveRuns`: the two predicates must not drift again.
   */
  async listForWorkflow(workflowId: string): Promise<ConductorRunListEntry[]> {
    const r = await this.pool.query<RunListRow>(
      `SELECT ${RUN_COLS_JOINED}, v.version AS workflow_version
         FROM conductor_runs r
         JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
        WHERE v.workflow_id = $1
        ORDER BY (r.status IN (${ACTIVE_RUN_STATUS_SQL})) DESC, r.started_at DESC
        LIMIT $2`,
      [workflowId, RUN_HISTORY_LIMIT],
    );
    return r.rows.map(toRunListEntry);
  }

  /** Persist a completed step (the resume checkpoint + audit record) and the run's
   *  advanced state in one transaction (FR-004 — durable before the next step begins). */
  async recordStepAndAdvance(input: {
    runId: string;
    seq: number;
    stepId: string;
    actor: JsonValue | null;
    postconditionOutcome: string | null;
    transitionTaken: string | null;
    nextStepId: string | null;
    context: JsonObject;
    status: RunStatus;
    /** Driver's lease token — the run UPDATE is fenced on it (throws RunLeaseLostError on mismatch). */
    claimedBy: string;
    /**
     * #1699 — when this step BEGAN. Omitted, the column falls back to its
     * `DEFAULT now()`, which is what every row carried until now: `now()` is
     * transaction-start time and `ended_at` is set in the same statement, so
     * `started_at == ended_at` and the duration was structurally lost for every
     * step, not only failed ones. Callers that know the real start (the driver,
     * which captures it before the effect runs; the await paths, which have the
     * await's `created_at`) pass it.
     */
    startedAt?: Date | null;
    /** #1699 — why the step did not complete normally (see `runError.ts`). */
    error?: ConductorRunError | null;
    /** ADR 0417 — an action's typed result, stored with this row. */
    result?: StoredActionResult;
    /** ADR 0417 — days after the step's end until the result's person fields go. */
    personalDataDays?: number;
    /**
     * ADR 0438 — the run's label set after this step, written with the step (the
     * checkpoint of ADR 0128). Absent = the column is left as it is (a run without a
     * label record keeps none).
     */
    runLabels?: LabelSet;
    /** ADR 0438 — the labels this step added to the run; absent = none. */
    stepLabels?: LabelSet;
  }, tx?: Transaction): Promise<void> {
    // ADR 0482 — handed a step's transaction, the step row and the run update join
    // it (the outer step commits); otherwise they run in their own transaction.
    if (tx) {
      await this.writeStepAndAdvance(tx.db, input);
      return;
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await this.writeStepAndAdvance(client, input);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async writeStepAndAdvance(
    client: Queryable,
    input: Parameters<ConductorRunStore['recordStepAndAdvance']>[0],
  ): Promise<void> {
    // ADR 0438 — the step's addition joins the STORED set, read under a row lock: a
    // user purge that narrowed the set while the step ran is not overwritten by the
    // drive's in-memory copy. Without a stored set the drive's copy is written.
    let runLabels = input.runLabels;
    let stepLabels = input.stepLabels;
    if (runLabels !== undefined) {
      const { rows } = await client.query<{ discretion_labels: unknown }>(
        'SELECT discretion_labels FROM conductor_runs WHERE id = $1 AND claimed_by = $2 FOR UPDATE',
        [input.runId, input.claimedBy],
      );
      // After the lock (a purge holds it until it commits): a person purged while
      // the step ran is filtered out of what the step adds.
      if (stepLabels !== undefined) stepLabels = await this.withoutPurgedReaders(client, stepLabels);
      const stored = rows.length > 0 ? readRunLabels(rows[0]!.discretion_labels) : null;
      if (stored !== null) runLabels = growRunLabels(stored, stepLabels);
    }
    await client.query(
      `INSERT INTO conductor_run_steps
         (run_id, step_id, seq, actor, postcondition_outcome, transition_taken, started_at, ended_at,
          error_code, error_message, error_detail, result, personal_data_until, discretion_labels)
       VALUES ($1, $2, $3, $4::jsonb, $5, $6, COALESCE($7::timestamptz, now()), now(), $8, $9, $10::jsonb,
               $11::jsonb,
               CASE WHEN $11::jsonb IS NULL THEN NULL ELSE now() + make_interval(days => $12::int) END,
               $13::jsonb)`,
      [
        input.runId,
        input.stepId,
        input.seq,
        input.actor === null ? null : JSON.stringify(input.actor),
        input.postconditionOutcome,
        input.transitionTaken,
        input.startedAt ?? null,
        input.error?.code ?? null,
        input.error?.message ?? null,
        input.error?.detail == null ? null : JSON.stringify(input.error.detail),
        input.result === undefined ? null : JSON.stringify(input.result),
        input.personalDataDays ?? DEFAULT_PERSONAL_DATA_RETENTION_DAYS,
        stepLabels === undefined || stepLabels.labels.length === 0
          ? null
          : JSON.stringify(storableRunLabels(stepLabels)),
      ],
    );
    const ended =
      input.status === 'completed' || input.status === 'failed' || input.status === 'cancelled';
    const upd = await client.query(
      // Fence on claimed_by: if a resume worker has taken this run over, the lease no longer
      // matches and 0 rows update — we roll back (the step row too) and signal RunLeaseLostError.
      // While the run stays 'running', refresh claimed_at — the per-step heartbeat the resume
      // worker uses to tell a live drive from an orphaned one.
      // #1699 — the run-level copy of the cause is written ONLY on the write that
      // ends the run, and only from that write's own error: a mid-run step that
      // recovered (a skipped human step) must not stamp the run as failed, and a
      // later terminal write must not inherit an earlier step's cause. On a
      // non-terminal write the columns are left exactly as they are rather than
      // nulled, so nothing can clobber a cause already recorded.
      // ADR 0438 — a completed run keeps no run-level cause: a step that completed with
      // a recorded cause (a refused `say`) leaves it on the step row only.
      `UPDATE conductor_runs
          SET current_step_id = $2, context = $3::jsonb, status = $4,
              ended_at = CASE WHEN $5 THEN now() ELSE ended_at END,
              error_code = CASE WHEN $5 THEN (CASE WHEN $4 = 'completed' THEN NULL ELSE $7 END) ELSE error_code END,
              error_message = CASE WHEN $5 THEN (CASE WHEN $4 = 'completed' THEN NULL ELSE $8 END) ELSE error_message END,
              claimed_at = CASE WHEN $4 = 'running' THEN now() ELSE claimed_at END,
              discretion_labels = COALESCE($9::jsonb, discretion_labels)
        WHERE id = $1 AND claimed_by = $6`,
      [
        input.runId,
        input.nextStepId,
        JSON.stringify(input.context),
        input.status,
        ended,
        input.claimedBy,
        input.error?.code ?? null,
        input.error?.message ?? null,
        runLabels === undefined ? null : JSON.stringify(storableRunLabels(runLabels)),
      ],
    );
    if ((upd.rowCount ?? 0) === 0) throw new RunLeaseLostError(input.runId);
  }

  /** Park a run as `waiting` at a step (a durable human await is open) without a step record. */
  async park(runId: string, stepId: string, context: JsonObject, claimedBy: string): Promise<void> {
    const r = await this.pool.query(
      `UPDATE conductor_runs SET status = 'waiting', current_step_id = $2, context = $3::jsonb
        WHERE id = $1 AND claimed_by = $4`,
      [runId, stepId, JSON.stringify(context), claimedBy],
    );
    if ((r.rowCount ?? 0) === 0) throw new RunLeaseLostError(runId);
  }

  /**
   * Atomically claim up to `limit` 'running' runs whose heartbeat (`claimed_at`) is
   * stale — i.e. older than `staleMs`, or never set (pre-migration rows). These are
   * runs orphaned by a process restart. `FOR UPDATE SKIP LOCKED` + the conditional
   * UPDATE make the claim exclusive, so concurrent workers/replicas never both grab
   * the same run. There is no dry-run filter: no path creates dry runs (CON-11).
   */
  async claimResumableRuns(claimerId: string, staleMs: number, limit: number): Promise<ConductorRun[]> {
    const safe = Math.min(Math.max(1, Math.trunc(limit)), 200);
    const r = await this.pool.query<RunRow>(
      `UPDATE conductor_runs
          SET claimed_by = $1, claimed_at = now()
        WHERE id IN (
          SELECT id FROM conductor_runs
           WHERE status = 'running'
             AND (claimed_at IS NULL OR claimed_at < now() - (interval '1 millisecond' * $2))
           ORDER BY started_at ASC
           LIMIT $3
           FOR UPDATE SKIP LOCKED
        )
        RETURNING ${RUN_COLS}`,
      [claimerId, staleMs, safe],
    );
    return r.rows.map(toRun);
  }

  /**
   * #759 — flag an administrator cancel request. Atomic on non-terminal status:
   * returns the updated run, or null when the run is already terminal (the
   * caller answers 409). A 'running' run keeps driving until its driver
   * observes the flag at the next step boundary; a 'waiting' run is
   * finalized immediately by the executor's cancel path.
   */
  async requestCancel(runId: string, requestedBy: string, tx?: Transaction): Promise<ConductorRun | null> {
    const r = await (tx?.db ?? this.pool).query<RunRow>(
      `UPDATE conductor_runs
          SET cancel_requested_by = $2, cancel_requested_at = now()
        WHERE id = $1 AND status IN ('running', 'waiting')
        RETURNING ${RUN_COLS}`,
      [runId, requestedBy],
    );
    return r.rows[0] ? toRun(r.rows[0]) : null;
  }

  /**
   * 'waiting' runs that carry a cancel flag, oldest request first. A cancel of a
   * waiting run ends it in the same transaction as the flag, so these are runs
   * whose driver parked after the flag was set and did not get to finalize.
   */
  async listWaitingWithCancelRequested(limit = 100): Promise<string[]> {
    const r = await this.pool.query<{ id: string }>(
      `SELECT id FROM conductor_runs
        WHERE status = 'waiting' AND cancel_requested_at IS NOT NULL
        ORDER BY cancel_requested_at ASC LIMIT $1`,
      [Math.min(Math.max(1, Math.trunc(limit)), 200)],
    );
    return r.rows.map((row) => row.id);
  }

  /** #759 — cheap per-step-boundary poll the driver uses to honour a cancel. */
  async isCancelRequested(runId: string): Promise<boolean> {
    const r = await this.pool.query<{ cancel_requested_at: Date | null }>(
      `SELECT cancel_requested_at FROM conductor_runs WHERE id = $1`,
      [runId],
    );
    return r.rows[0]?.cancel_requested_at != null;
  }

  /** The run's step trace. `withResult` (ADR 0417) adds each step's typed-result
   *  overview (`result`), for the run route; positions are never included. */
  async stepsForRun(runId: string, opts: { withResult?: boolean } = {}, tx?: Transaction): Promise<ConductorRunStep[]> {
    const r = await (tx?.db ?? this.pool).query<StepRow>(
      `SELECT ${opts.withResult ? STEP_COLS_WITH_RESULT : STEP_COLS} FROM conductor_run_steps WHERE run_id = $1 ORDER BY seq ASC`,
      [runId],
    );
    return r.rows.map(toStep);
  }

  /**
   * ADR 0417 — the typed action results of a run, positions included, in step
   * order, from `fromSeq` on and at most `maxRows` rows (a page never needs more
   * rows than its limit plus one). Scoped to `workflowId`: a run of another workflow reads as `null`
   * (the route answers 404), never as an empty list.
   */
  async typedResultsForRun(
    runId: string,
    workflowId: string,
    opts: { stepId?: string; fromSeq?: number; maxRows?: number } = {},
  ): Promise<RunStepTypedResult[] | null> {
    const owner = await this.pool.query<{ workflow_id: string }>(
      `SELECT v.workflow_id FROM conductor_runs r
         JOIN conductor_workflow_versions v ON v.id = r.workflow_version_id
        WHERE r.id = $1`,
      [runId],
    );
    if (owner.rows[0]?.workflow_id !== workflowId) return null;
    const { rows } = await this.pool.query<{
      id: string;
      step_id: string;
      seq: number;
      result: StoredActionResult;
      personal_data_until: Date | null;
      personal_data_removed_at: Date | null;
    }>(
      `SELECT id, step_id, seq, result, personal_data_until, personal_data_removed_at
         FROM conductor_run_steps
        WHERE run_id = $1 AND result IS NOT NULL AND ($2::text IS NULL OR step_id = $2) AND seq >= $3
        ORDER BY seq ASC
        LIMIT $4`,
      [runId, opts.stepId ?? null, opts.fromSeq ?? 0, opts.maxRows ?? null],
    );
    return rows.map((r) => ({
      id: r.id,
      stepId: r.step_id,
      seq: r.seq,
      kind: r.result.kind,
      data: r.result.data,
      personalDataUntil: r.personal_data_until,
      personalDataRemovedAt: r.personal_data_removed_at,
    }));
  }

  /** ADR 0417 — step rows whose person-field retention has passed, oldest first. */
  async personalDataDue(limit: number): Promise<Array<{ id: string; result: StoredActionResult }>> {
    const { rows } = await this.pool.query<{ id: string; result: StoredActionResult }>(
      `SELECT id, result FROM conductor_run_steps
        WHERE personal_data_until <= now() AND personal_data_removed_at IS NULL AND result IS NOT NULL
        ORDER BY personal_data_until ASC
        LIMIT $1`,
      [limit],
    );
    return rows;
  }

  /** ADR 0186 / 0417 — entries of not-yet-expired results that belong to one of
   *  `emails` (lower-cased): positions by `person.email`; messages by `to` or by
   *  covering such a position (`itemIds`), the same rule the purge applies. */
  async countPersonEntries(emails: readonly string[]): Promise<{ positions: number; messages: number }> {
    if (emails.length === 0) return { positions: 0, messages: 0 };
    const { rows } = await this.pool.query<{ positions: number | string; messages: number | string }>(
      `SELECT
         COALESCE(SUM((SELECT count(*) FROM jsonb_array_elements(${jsonArray("s.result->'data'->'items'")}) it
                        WHERE lower(it->'person'->>'email') = ANY($1::text[]))), 0) AS positions,
         COALESCE(SUM((SELECT count(*) FROM jsonb_array_elements(${jsonArray("s.result->'data'->'messages'")}) m
                        WHERE m->>'to' <> '' AND (lower(m->>'to') = ANY($1::text[]) OR EXISTS (
                          SELECT 1 FROM jsonb_array_elements_text(${jsonArray("m->'itemIds'")}) iid
                            JOIN jsonb_array_elements(${jsonArray("s.result->'data'->'items'")}) it ON it->>'id' = iid
                           WHERE lower(it->'person'->>'email') = ANY($1::text[]))))), 0) AS messages
         FROM conductor_run_steps s
        WHERE s.result IS NOT NULL AND s.personal_data_removed_at IS NULL`,
      [emails],
    );
    return { positions: Number(rows[0]?.positions ?? 0), messages: Number(rows[0]?.messages ?? 0) };
  }

  /** ADR 0186 / 0417 — the step rows holding an entry of one of `emails`. */
  async resultsWithPerson(emails: readonly string[]): Promise<Array<{ id: string; result: StoredActionResult }>> {
    if (emails.length === 0) return [];
    const { rows } = await this.pool.query<{ id: string; result: StoredActionResult }>(
      `SELECT s.id, s.result FROM conductor_run_steps s
        WHERE s.result IS NOT NULL AND s.personal_data_removed_at IS NULL
          AND (EXISTS (SELECT 1 FROM jsonb_array_elements(${jsonArray("s.result->'data'->'items'")}) it
                        WHERE lower(it->'person'->>'email') = ANY($1::text[]))
            OR EXISTS (SELECT 1 FROM jsonb_array_elements(${jsonArray("s.result->'data'->'messages'")}) m
                        WHERE lower(m->>'to') = ANY($1::text[])))`,
      [emails],
    );
    return rows;
  }

  /**
   * ADR 0186 / 0417 — write back a result one person was removed from. Only if the
   * row still holds exactly what the purge read and the retention has not run: a
   * write over a row the sweep stripped meanwhile would put everyone else's person
   * fields back under a "removed" stamp. `false` = the row changed; read it again.
   */
  async storePersonRemoved(id: string, read: StoredActionResult, next: StoredActionResult): Promise<boolean> {
    const upd = await this.pool.query(
      `UPDATE conductor_run_steps SET result = $3::jsonb
        WHERE id = $1 AND personal_data_removed_at IS NULL AND result = $2::jsonb`,
      [id, JSON.stringify(read), JSON.stringify(next)],
    );
    return (upd.rowCount ?? 0) > 0;
  }

  /**
   * ADR 0417 — write a result without person fields back; a row already done is left
   * as is. `result IS NOT NULL`: a row whose run's content went meanwhile (ADR 0443)
   * stays empty rather than getting the stripped result back.
   */
  async storePersonalDataRemoved(id: string, result: StoredActionResult): Promise<boolean> {
    const upd = await this.pool.query(
      `UPDATE conductor_run_steps SET result = $2::jsonb, personal_data_removed_at = now()
        WHERE id = $1 AND personal_data_removed_at IS NULL AND result IS NOT NULL`,
      [id, JSON.stringify(result)],
    );
    return (upd.rowCount ?? 0) > 0;
  }
  /**
   * ADR 0438 / ADR 0186 — run and step rows whose stored label sets name the
   * person as a reader of a `context` label (`users.id` / idaria user id).
   */
  async countLabelReaderRows(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: number | string }>(
      `SELECT (SELECT count(*) FROM conductor_runs WHERE ${LABEL_MATCH})
            + (SELECT count(*) FROM conductor_run_steps WHERE ${LABEL_MATCH})
            + (SELECT count(*) FROM conductor_run_steps WHERE ${VIOLATION_MATCH}) AS n`,
      [userId],
    );
    return Number(rows[0]?.n ?? 0);
  }

  /** `set` without every person a purge marker names (see migration 0021). */
  private async withoutPurgedReaders(client: Queryable, set: LabelSet): Promise<LabelSet> {
    const ids = namedUserIds(set);
    if (ids.length === 0) return set;
    const byHash = new Map(ids.map((id) => [userHash(id), id]));
    const { rows } = await client.query<{ user_hash: string }>(
      'SELECT user_hash FROM conductor_label_reader_purges WHERE user_hash = ANY($1::text[])',
      [[...byHash.keys()]],
    );
    return withoutPurged(set, new Set(rows.map((r) => byHash.get(r.user_hash)!)));
  }

  /**
   * ADR 0438 / ADR 0186 — remove the person from every reader list of the
   * stored run and step label sets. Removing a reader narrows a label, so a
   * purged set is never wider than before; a list left empty means nobody
   * may read it. One transaction for both tables; returns the rows changed.
   */
  async removeLabelReader(userId: string): Promise<number> {
    // A step running now adds what it read before. The marker is committed first,
    // so a step whose write starts after it filters the person out; only a write
    // already in flight at that moment (one transaction) can slip past.
    await this.pool.query(
      `INSERT INTO conductor_label_reader_purges (user_hash) VALUES ($1)
       ON CONFLICT (user_hash) DO UPDATE SET purged_at = now()`,
      [userHash(userId)],
    );
    await this.pool.query(
      `DELETE FROM conductor_label_reader_purges WHERE purged_at < now() - make_interval(days => $1::int)`,
      [LABEL_PURGE_MARKER_DAYS],
    );
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      let changed = 0;
      for (const table of ['conductor_runs', 'conductor_run_steps'] as const) {
        const r = await client.query(
          `UPDATE ${table} SET discretion_labels = ${WITHOUT_READER_SQL} WHERE ${LABEL_MATCH}`,
          [userId],
        );
        changed += r.rowCount ?? 0;
      }
      // A refusal recorded on a step names label ids; the person's own context id goes.
      const v = await client.query(
        `UPDATE conductor_run_steps
            SET error_detail = replace(error_detail::text, 'owner:' || $1::text, 'owner:removed')::jsonb
          WHERE ${VIOLATION_MATCH}`,
        [userId],
      );
      changed += v.rowCount ?? 0;
      await client.query('COMMIT');
      return changed;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }
}
