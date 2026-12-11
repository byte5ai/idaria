-- ADR 0417 — typed action results (`workflowActionResult@1`) live with the step row,
-- not in the run context: positions and messages carry person data, and the context
-- feeds later prompts. `personal_data_until` is set when the row is written (end of
-- the step + the graph's `retention.personalDataDays`, default 90); the retention
-- sweep strips the person fields after it and stamps `personal_data_removed_at`.
-- Forward-only, idempotent.

ALTER TABLE conductor_run_steps
  ADD COLUMN IF NOT EXISTS result                   JSONB,
  ADD COLUMN IF NOT EXISTS personal_data_until      TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS personal_data_removed_at TIMESTAMPTZ;

-- The sweep's only access path: rows still holding person data, oldest due first.
CREATE INDEX IF NOT EXISTS conductor_run_steps_personal_data_due_idx
  ON conductor_run_steps (personal_data_until)
  WHERE personal_data_until IS NOT NULL AND personal_data_removed_at IS NULL;
