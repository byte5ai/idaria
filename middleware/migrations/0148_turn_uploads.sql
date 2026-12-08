-- ── ADR-0415 — a plugin tool reads the bound uploads of its turn ──────────
-- `turnUploads@1` hands a plugin the bytes of a file a person just handed an
-- agent, through the binding of ADR-0178 (`attachment_scope_bindings`). The
-- binding row therefore records, when it is written (the ingest of the turn
-- the file arrived on, first sighting wins), who sent the file and with which
-- message, and later whether the instance's copy has ended:
--
--   upload_id            opaque handle a plugin sees instead of the storage key
--   sender_principal     conversation principal of the author (ADR-0032),
--                        taken from the kernel's record of the turn, never
--                        from a plugin-visible scope
--   turn_key             the kernel turn the upload arrived in (`inCurrentTurn`)
--   message_id           platform id of the carrying message, when stated
--   reply_to_message_id  platform id the carrying message replied to
--   channel_conversation_id
--                        the channel-native conversation the message came in;
--                        message ids are unique per conversation only, so a
--                        reply is bound to a plugin's sent message by both
--   file_name, media_type, size_bytes
--                        as the channel stated them; the name is cleaned and cut
--                        to 120 characters by the kernel before it is written
--   first_plugin_read_at the first read through `turnUploads@1` (14-day retention)
--   released_at, released_reason
--                        the copy ended: released by the plugin, swept by
--                        retention or by `chat_upload_retention_days`. A released
--                        row is unreadable for every reader, `read_attachment`
--                        included.
--   object_deleted_at    the object of a released row is gone from the store;
--                        unset after a failed delete, so the retention sweep
--                        deletes it again
--
-- A binding written before this migration has no sender and is not readable
-- through `turnUploads@1` (ADR-0415); `read_attachment` reads it as before.
--
-- `turn_upload_audit`: one row per read and per release through the service
-- (and per retention release of an upload a plugin read). Never the bytes,
-- never a file name beyond its extension. Part of the user purge (ADR-0186),
-- through `sender_principal`.
--
-- Idempotent: the schema CI gate applies every file twice.

ALTER TABLE attachment_scope_bindings
  ADD COLUMN IF NOT EXISTS upload_id            UUID,
  ADD COLUMN IF NOT EXISTS sender_principal     TEXT,
  ADD COLUMN IF NOT EXISTS turn_key             TEXT,
  ADD COLUMN IF NOT EXISTS message_id           TEXT,
  ADD COLUMN IF NOT EXISTS reply_to_message_id  TEXT,
  ADD COLUMN IF NOT EXISTS channel_conversation_id TEXT,
  ADD COLUMN IF NOT EXISTS file_name            TEXT,
  ADD COLUMN IF NOT EXISTS media_type           TEXT,
  ADD COLUMN IF NOT EXISTS size_bytes           BIGINT,
  ADD COLUMN IF NOT EXISTS first_plugin_read_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS released_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS released_reason      TEXT,
  ADD COLUMN IF NOT EXISTS object_deleted_at    TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS attachment_scope_bindings_upload_idx
  ON attachment_scope_bindings (upload_id)
  WHERE upload_id IS NOT NULL;

-- What one call may list: the sender's live uploads in one conversation.
CREATE INDEX IF NOT EXISTS attachment_scope_bindings_sender_idx
  ON attachment_scope_bindings (scope_kind, scope_ref, sender_principal, bound_at DESC)
  WHERE sender_principal IS NOT NULL AND released_at IS NULL;

-- The retention sweep: live rows by age of the first plugin read and of the binding.
CREATE INDEX IF NOT EXISTS attachment_scope_bindings_first_read_idx
  ON attachment_scope_bindings (first_plugin_read_at)
  WHERE first_plugin_read_at IS NOT NULL AND released_at IS NULL;

CREATE INDEX IF NOT EXISTS attachment_scope_bindings_live_bound_idx
  ON attachment_scope_bindings (bound_at)
  WHERE released_at IS NULL;

-- The sweep's retry of a failed delete: released rows whose object is not gone.
CREATE INDEX IF NOT EXISTS attachment_scope_bindings_undeleted_idx
  ON attachment_scope_bindings (released_at)
  WHERE released_at IS NOT NULL AND object_deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS turn_upload_audit (
  id               UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  action           TEXT        NOT NULL CHECK (action IN ('read', 'release')),
  plugin_id        TEXT        NOT NULL,
  agent_slug       TEXT,
  scope_kind       TEXT        NOT NULL,
  scope_ref        TEXT        NOT NULL,
  sender_principal TEXT        NOT NULL,
  upload_id        UUID        NOT NULL,
  sha256           TEXT,
  size_bytes       BIGINT,
  media_type       TEXT,
  file_extension   TEXT,
  reason           TEXT
);

CREATE INDEX IF NOT EXISTS turn_upload_audit_sender_idx
  ON turn_upload_audit (sender_principal);

CREATE INDEX IF NOT EXISTS turn_upload_audit_plugin_idx
  ON turn_upload_audit (plugin_id, at DESC);

-- rollback: DROP TABLE turn_upload_audit; ALTER TABLE attachment_scope_bindings DROP COLUMN upload_id, DROP COLUMN sender_principal, DROP COLUMN turn_key, DROP COLUMN message_id, DROP COLUMN reply_to_message_id, DROP COLUMN channel_conversation_id, DROP COLUMN file_name, DROP COLUMN media_type, DROP COLUMN size_bytes, DROP COLUMN first_plugin_read_at, DROP COLUMN released_at, DROP COLUMN released_reason, DROP COLUMN object_deleted_at;
