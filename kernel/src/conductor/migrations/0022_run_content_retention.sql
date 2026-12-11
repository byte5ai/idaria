-- ADR 0443 — a finished run's content leaves after the workflow's retention (#2641).
--
-- `conductor_runs.content_removed_at` marks an ended run whose content the retention
-- sweep has blanked (`runContentRetention.ts`): the run context, the run's and its
-- steps' error texts and label sets, the steps' typed results, the human steps'
-- texts and answers. Status, times, the step list and the error codes stay. NULL =
-- not swept (yet). Due at `ended_at + graph.retention.personalDataDays` of the run's
-- workflow version (default 90 days, ADR 0417), computed by the sweep, so the column
-- needs no backfill.
--
-- The partial index serves the sweep: ended runs not swept yet, oldest end first.
--
-- Forward-only, idempotent (schema CI applies every file twice).

ALTER TABLE conductor_runs
  ADD COLUMN IF NOT EXISTS content_removed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS conductor_runs_content_due_idx
  ON conductor_runs (ended_at)
  WHERE ended_at IS NOT NULL AND content_removed_at IS NULL;
