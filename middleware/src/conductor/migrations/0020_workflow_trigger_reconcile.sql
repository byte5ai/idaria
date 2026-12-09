-- #2669 / ADR 0435 — the `workflow` trigger reconciles evaluations lost to a process
-- kill, its lookups get indexes, and nothing indexes the never-set `is_dry_run` any more
-- (#2640).
--
-- 1. Evaluation marks on the SOURCE run. `notifyRunEnded` evaluates a run's follow-ups
--    fire-and-forget after the terminal row is committed; a kill in that window lost the
--    evaluation (version 1: at most once). Now the evaluation first claims the run
--    (`follow_ups_claimed_at`, claim-then-evaluate like `conductor_awaits.notified_at`)
--    and marks it done (`follow_ups_evaluated_at`). A reconciliation pass picks up
--    'completed'/'failed' runs of the last 24h whose evaluation is not done and whose
--    claim is missing or stale. 'cancelled' runs start nothing and are never picked up.
--
--    Existing terminal runs count as evaluated: they ended under version 1, which has
--    either evaluated them or lost them for good. Without the backfill the first pass
--    after deploy would re-evaluate a day of runs. The backfill runs only together with
--    the column it fills, so a re-run never marks a newer run as evaluated.
--
-- 2. A unique key on the FOLLOW-UP run: one run per (source run, target workflow).
--    `trigger_source.targetWorkflowId` is written by the kernel since this change; the
--    advisory lock plus lookup in the start's transaction stays the first line, the
--    index is the second one a concurrent pass or replica cannot get past. Follow-ups
--    written by version 1 have no `targetWorkflowId` (NULL), so they never collide.
--    Its leading column is also the read path of the follow-up lookup by source run.
--
-- 3. The rate bound's count reads (sourceWorkflowId, started_at) of `workflow` runs.
--
-- 4. `is_dry_run` was never set (#2640: previews store no run, ADR 0043). The partial
--    indexes of 0004, 0007 and 0014 are rebuilt without it, and the kernel no longer
--    names it. The COLUMN stays for one release: the updater's rollback does not undo
--    migrations (ADR 0156), and the previous image (or an old replica during a rolling
--    update) still filters on it. A later conductor migration drops it; no file before
--    this one has to be skipped on re-apply until then.
--
-- Idempotent, because schema CI double-applies every file in this series.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'conductor_runs'
       AND column_name = 'follow_ups_evaluated_at'
  ) THEN
    ALTER TABLE conductor_runs ADD COLUMN follow_ups_claimed_at TIMESTAMPTZ;
    ALTER TABLE conductor_runs ADD COLUMN follow_ups_evaluated_at TIMESTAMPTZ;
    UPDATE conductor_runs
       SET follow_ups_evaluated_at = COALESCE(ended_at, now())
     WHERE status IN ('completed', 'failed');
  END IF;
END $$;

-- The reconciliation pass: ended runs whose follow-ups are still owed.
CREATE INDEX IF NOT EXISTS conductor_runs_follow_ups_owed_idx
  ON conductor_runs (ended_at)
  WHERE status IN ('completed', 'failed') AND follow_ups_evaluated_at IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS conductor_runs_workflow_follow_up_uniq
  ON conductor_runs ((trigger_source->>'sourceRunId'), (trigger_source->>'targetWorkflowId'))
  WHERE trigger_kind = 'workflow';

CREATE INDEX IF NOT EXISTS conductor_runs_workflow_rate_idx
  ON conductor_runs ((trigger_source->>'sourceWorkflowId'), started_at)
  WHERE trigger_kind = 'workflow';

-- #2640 — the three partial indexes without the `is_dry_run` predicate, same names.
-- Every run has `is_dry_run = false`, so the rebuilt index holds the same rows and the
-- previous image's queries (`... AND is_dry_run = false`) still imply its predicate.
DROP INDEX IF EXISTS conductor_runs_running_idx;
CREATE INDEX conductor_runs_running_idx
  ON conductor_runs (claimed_at, started_at)
  WHERE status = 'running';

DROP INDEX IF EXISTS conductor_runs_terminal_ended_idx;
CREATE INDEX conductor_runs_terminal_ended_idx
  ON conductor_runs (ended_at)
  WHERE status IN ('completed', 'failed');

DROP INDEX IF EXISTS conductor_runs_cancelled_ended_idx;
CREATE INDEX conductor_runs_cancelled_ended_idx
  ON conductor_runs (ended_at)
  WHERE status = 'cancelled';

-- rollback: DROP INDEX IF EXISTS conductor_runs_follow_ups_owed_idx;
-- rollback: DROP INDEX IF EXISTS conductor_runs_workflow_follow_up_uniq;
-- rollback: DROP INDEX IF EXISTS conductor_runs_workflow_rate_idx;
-- rollback: ALTER TABLE conductor_runs DROP COLUMN follow_ups_evaluated_at;
-- rollback: ALTER TABLE conductor_runs DROP COLUMN follow_ups_claimed_at;
-- rollback: recreate the three indexes above with `AND is_dry_run = false` (0004, 0007, 0014).
