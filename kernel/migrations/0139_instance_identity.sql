-- ── ADR-0397 (#2461) — the installation's own identity ──
-- One row holding a random id this database was created with. The web UI keys
-- its browser chat cache by it, so a browser that once talked to another
-- installation at the same address never pushes that installation's chats
-- here, and the chat routes refuse a write meant for another installation.
--
-- The id lives in the database on purpose, never in ENV or the hostname: a
-- restored backup keeps its id (its chats come back with it), and a fresh
-- database (new volumes, a reinstall) gets a new one. A copy of the database
-- shares the id, like it shares the chats.
--
-- No secret: the id names the installation, it authorises nothing. Read once
-- per process (`platform/instanceIdentity.ts`).
--
-- Idempotent: the schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS instance_identity (
  id          BOOLEAN     PRIMARY KEY DEFAULT true CHECK (id),
  instance_id UUID        NOT NULL DEFAULT gen_random_uuid(),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO instance_identity (id) VALUES (true)
ON CONFLICT (id) DO NOTHING;
