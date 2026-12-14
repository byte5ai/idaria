-- Wave R3 — the code says "chat": rename the routine column of this series.
--
--   column routines.conversation_ref -> chat_ref                             (0001)
--
-- and, inside it, the kernel's own reference shape
-- {"kind":"channel","channelId":…,"conversationId":…} (channels/coreApi.ts) and
-- a bare {"conversationId":…}: the key becomes chatId. A channel's own
-- reference (a Bot Framework reference, a web chat reference with its
-- sessionId) is not touched.
--
-- The core counterpart is migrations/0161_conversation_to_chat.sql.
--
-- Not reversible by an image rollback (accepted residual risk,
-- docs/upgrading.md). Idempotent.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs:
-- renames-column: routines.conversation_ref chat_ref

DO $$
DECLARE
  here text := quote_ident(current_schema()) || '.';
  routines regclass := to_regclass(here || 'routines');
BEGIN
  IF routines IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = routines AND attname = 'conversation_ref' AND NOT attisdropped)
     AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = routines AND attname = 'chat_ref' AND NOT attisdropped)
  THEN
    EXECUTE format('ALTER TABLE %s RENAME COLUMN conversation_ref TO chat_ref', routines);
  END IF;
END
$$;

UPDATE routines
   SET chat_ref = (chat_ref - 'conversationId') || jsonb_build_object('chatId', chat_ref -> 'conversationId')
 WHERE jsonb_typeof(chat_ref) = 'object'
   AND chat_ref ? 'conversationId' AND NOT chat_ref ? 'chatId'
   AND (chat_ref ->> 'kind' = 'channel' OR chat_ref = jsonb_build_object('conversationId', chat_ref -> 'conversationId'));

-- rollback: reverse the rename and the key move by hand, or restore the snapshot taken before the update.
