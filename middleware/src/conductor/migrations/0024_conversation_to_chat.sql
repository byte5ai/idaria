-- Wave R3 — the code says "chat": rename the Conductor names of this series.
--
--   column conductor_channel_bindings.conversation_ref -> chat_ref          (0001)
--
-- and the stored JSON that names the concept:
--
--   conductor_runs.context            key conversationId -> chatId: the chat a
--                                     run speaks into (say steps, discussions).
--                                     A run that is under way at update time
--                                     keeps its target.
--   conductor_workflow_versions.graph,
--   conductor_workflow_drafts.graph   the path `ctx.conversationId` in guards
--                                     and prompts -> `ctx.chatId`
--   conductor_channel_bindings.chat_ref
--                                     the kernel's own reference shapes
--                                     {"conversationId":…} and
--                                     {"kind":"channel","channelId":…,"conversationId":…}
--                                     -> key chatId. A channel's own reference
--                                     (a Bot Framework reference) is not touched.
--
-- The core counterpart is migrations/0161_conversation_to_chat.sql.
--
-- Not reversible by an image rollback (accepted residual risk,
-- docs/upgrading.md). Idempotent: the rename runs only while the old column
-- exists and the new one does not; the updates match only old-shaped values.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs:
-- renames-column: conductor_channel_bindings.conversation_ref chat_ref

DO $$
DECLARE
  here text := quote_ident(current_schema()) || '.';
  bindings regclass := to_regclass(here || 'conductor_channel_bindings');
BEGIN
  IF bindings IS NOT NULL
     AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = bindings AND attname = 'conversation_ref' AND NOT attisdropped)
     AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = bindings AND attname = 'chat_ref' AND NOT attisdropped)
  THEN
    EXECUTE format('ALTER TABLE %s RENAME COLUMN conversation_ref TO chat_ref', bindings);
  END IF;
END
$$;

UPDATE conductor_channel_bindings
   SET chat_ref = (chat_ref - 'conversationId') || jsonb_build_object('chatId', chat_ref -> 'conversationId')
 WHERE jsonb_typeof(chat_ref) = 'object'
   AND chat_ref ? 'conversationId' AND NOT chat_ref ? 'chatId'
   AND (chat_ref ->> 'kind' = 'channel' OR chat_ref = jsonb_build_object('conversationId', chat_ref -> 'conversationId'));

UPDATE conductor_runs
   SET context = (context - 'conversationId') || jsonb_build_object('chatId', context -> 'conversationId')
 WHERE jsonb_typeof(context) = 'object' AND context ? 'conversationId' AND NOT context ? 'chatId';

UPDATE conductor_workflow_versions
   SET graph = replace(graph::text, 'ctx.conversationId', 'ctx.chatId')::jsonb
 WHERE graph::text LIKE '%ctx.conversationId%';

UPDATE conductor_workflow_drafts
   SET graph = replace(graph::text, 'ctx.conversationId', 'ctx.chatId')::jsonb
 WHERE graph::text LIKE '%ctx.conversationId%';

-- rollback: reverse the rename and the key moves by hand, or restore the snapshot taken before the update.
