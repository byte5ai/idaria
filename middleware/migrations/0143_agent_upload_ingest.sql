-- ── An agent can keep uploads from its model (ADR-0433) ────────────────────
-- `agents.upload_ingest`: 'on' (default, today's behaviour) or 'off'. With
-- 'off' no model request of the agent's turns carries the content, the name,
-- the key or a link of a file a person sent; the file is still bound to the
-- conversation and its sender (ADR-0178, ADR-0415) for plugin tools.
--
-- `attachment_scope_bindings.withheld_from_models`: an upload that arrived on
-- a turn with ingest off. Every kernel reader for a model refuses it, for
-- every agent of the room.
--
-- Idempotent (the CI schema job applies everything twice).

ALTER TABLE agents ADD COLUMN IF NOT EXISTS upload_ingest TEXT NOT NULL DEFAULT 'on';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'agents_upload_ingest_check' AND conrelid = 'agents'::regclass
  ) THEN
    ALTER TABLE agents ADD CONSTRAINT agents_upload_ingest_check CHECK (upload_ingest IN ('on', 'off'));
  END IF;
END $$;

ALTER TABLE attachment_scope_bindings
  ADD COLUMN IF NOT EXISTS withheld_from_models BOOLEAN NOT NULL DEFAULT FALSE;

-- rollback: ALTER TABLE agents DROP CONSTRAINT agents_upload_ingest_check, DROP COLUMN upload_ingest; ALTER TABLE attachment_scope_bindings DROP COLUMN withheld_from_models;
