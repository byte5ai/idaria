-- 0165_attachment_bindings_room_index.sql
--
-- Every turn asks whether its chat holds a live upload, to decide whether
-- `read_attachment` and `transcribe_recording` are offered
-- (`PostgresAttachmentBindingStore.hasReadableBinding`). The existing room
-- index covers only rows with a sender, so this lookup gets its own.

CREATE INDEX IF NOT EXISTS attachment_scope_bindings_live_room_idx
  ON attachment_scope_bindings (scope_kind, scope_ref)
  WHERE released_at IS NULL;
