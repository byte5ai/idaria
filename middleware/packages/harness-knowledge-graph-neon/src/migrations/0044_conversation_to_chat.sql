-- Wave R3 — the code says "chat": rename the Teams objects of this series.
--
--   table  teams_conversation_refs            -> teams_chat_refs              (0031)
--          teams_conversation_refs_pkey       -> teams_chat_refs_pkey
--   column teams_chat_refs.conversation_id    -> chat_id
--   column teams_attachments.conversation_id  -> chat_id                      (0013)
--   index  idx_teams_attachments_conversation -> idx_teams_attachments_chat
--
-- Both tables are written by the Teams channel plugin through the pool the
-- kernel lends it (kernelSqlRelations.ts): the plugin version that follows this
-- rename has to be installed with the kernel that carries this file. The JSON
-- in `teams_chat_refs.ref` is a Bot Framework reference; its keys are
-- Microsoft's and are not touched.
--
-- The core counterpart is migrations/0161_conversation_to_chat.sql.
--
-- Not reversible by an image rollback (accepted residual risk,
-- docs/upgrading.md). Idempotent: every rename runs only while the old name
-- exists and the new one does not.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs:
-- renames-table: teams_conversation_refs teams_chat_refs
-- renames-column: teams_attachments.conversation_id chat_id

DO $$
DECLARE
  here text := quote_ident(current_schema()) || '.';
  refs regclass;
  attachments regclass := to_regclass(here || 'teams_attachments');
BEGIN
  IF to_regclass(here || 'teams_conversation_refs') IS NOT NULL AND to_regclass(here || 'teams_chat_refs') IS NULL THEN
    EXECUTE format('ALTER TABLE %s RENAME TO teams_chat_refs', to_regclass(here || 'teams_conversation_refs'));
  END IF;
  refs := to_regclass(here || 'teams_chat_refs');

  IF refs IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = refs AND attname = 'conversation_id' AND NOT attisdropped)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = refs AND attname = 'chat_id' AND NOT attisdropped)
    THEN
      EXECUTE format('ALTER TABLE %s RENAME COLUMN conversation_id TO chat_id', refs);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = refs AND conname = 'teams_conversation_refs_pkey')
       AND NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = refs AND conname = 'teams_chat_refs_pkey')
    THEN
      EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT teams_conversation_refs_pkey TO teams_chat_refs_pkey', refs);
    END IF;
  END IF;

  IF attachments IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = attachments AND attname = 'conversation_id' AND NOT attisdropped)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = attachments AND attname = 'chat_id' AND NOT attisdropped)
    THEN
      EXECUTE format('ALTER TABLE %s RENAME COLUMN conversation_id TO chat_id', attachments);
    END IF;
    IF to_regclass(here || 'idx_teams_attachments_conversation') IS NOT NULL
       AND to_regclass(here || 'idx_teams_attachments_chat') IS NULL
    THEN
      EXECUTE format('ALTER INDEX %s RENAME TO idx_teams_attachments_chat', to_regclass(here || 'idx_teams_attachments_conversation'));
    END IF;
  END IF;
END
$$;

-- rollback: reverse the renames by hand, or restore the snapshot taken before the update.
