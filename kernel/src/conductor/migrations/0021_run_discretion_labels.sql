-- ADR 0438 — a conductor run carries a discretion label set (ADR 0019).
--
-- 1. `conductor_runs.discretion_labels` — the run's label set, in the serialised form
--    of ADR 0019 (`serializeLabelSet`, a JSON array). It only grows and is written in
--    the transaction that writes a step result (the checkpoint of ADR 0128), so it
--    survives a restart with the step it belongs to. NULL = a run from before this
--    migration: it has no label record and runs by the rules in force before (no
--    seeding, no egress checks of ADR 0438, `pass` as in ADR 0435). No run is labelled
--    after the fact, so the column has no default and no backfill.
--
-- 2. `conductor_run_steps.discretion_labels` — the labels the step added to the run
--    (NULL for a step that added nothing and for every step written before).
--
--    `context` labels name readers by user id: both columns are person data, and the
--    user purge (ADR 0186, ADR 0426) removes the person from their reader lists.
--
-- 3. `discretion_flow_audit.run_id` / `step_id` — a flow decision of a run names the
--    run and the step, as one of a turn names the turn. The table belongs to the core
--    series (migration 0098), which the kernel applies before this series; the guard
--    keeps a database without it applying cleanly.
--
-- 4. `conductor_label_reader_purges` — the SHA-256 of a user id the purge removed from
--    the label sets, kept 30 days. A step that was running during the purge filters
--    what it adds against it, so its write does not bring the person back. Only the
--    hash is kept; rows older than 30 days are deleted by the next purge.
--
-- Forward-only, idempotent (schema CI applies every file twice).

ALTER TABLE conductor_runs
  ADD COLUMN IF NOT EXISTS discretion_labels JSONB;

ALTER TABLE conductor_run_steps
  ADD COLUMN IF NOT EXISTS discretion_labels JSONB;

CREATE TABLE IF NOT EXISTS conductor_label_reader_purges (
  user_hash  TEXT PRIMARY KEY,
  purged_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

DO $$
BEGIN
  IF to_regclass('discretion_flow_audit') IS NOT NULL THEN
    ALTER TABLE discretion_flow_audit ADD COLUMN IF NOT EXISTS run_id  TEXT;
    ALTER TABLE discretion_flow_audit ADD COLUMN IF NOT EXISTS step_id TEXT;
    CREATE INDEX IF NOT EXISTS discretion_flow_audit_run_idx
      ON discretion_flow_audit (run_id) WHERE run_id IS NOT NULL;
  END IF;
END $$;

-- rollback:
--   DROP TABLE IF EXISTS conductor_label_reader_purges;
--   DROP INDEX IF EXISTS discretion_flow_audit_run_idx;
--   ALTER TABLE discretion_flow_audit DROP COLUMN IF EXISTS step_id, DROP COLUMN IF EXISTS run_id;
--   ALTER TABLE conductor_run_steps DROP COLUMN IF EXISTS discretion_labels;
--   ALTER TABLE conductor_runs DROP COLUMN IF EXISTS discretion_labels;
