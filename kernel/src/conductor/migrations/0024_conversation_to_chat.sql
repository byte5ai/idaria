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

-- A stored graph names the chat in two more places, both inside `triggers[]`:
--
--   * `pass` of a workflow trigger (ADR 0435) maps a key of the follow-up's
--     context to a path into the ending run's context, written without the
--     `ctx.` prefix. The context key is `chatId` now (statement above), so a
--     stored path `conversationId` would resolve to nothing and the chat would
--     silently not cross; a stored target key `conversationId` would write a
--     context key no step reads.
--   * `filter` of an event trigger is evaluated with the event payload under
--     `ctx` and under `stepResult`, and the payload key is `chatId` now.
--
-- Only `triggers[]` is touched for `stepResult.`: in a step's guard or
-- postcondition `stepResult` is that step's own result, which may be a
-- third-party tool's and keeps its keys.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['conductor_workflow_versions', 'conductor_workflow_drafts'] LOOP
    EXECUTE format($sql$
      UPDATE %1$I AS w
         SET graph = jsonb_set(w.graph, '{triggers}', (
               SELECT jsonb_agg(
                        CASE WHEN jsonb_typeof(t.trig) <> 'object' THEN t.trig ELSE
                          t.trig
                          || CASE WHEN jsonb_typeof(t.trig -> 'pass') = 'object' THEN jsonb_build_object('pass', (
                               SELECT COALESCE(jsonb_object_agg(
                                        CASE WHEN p.key = 'conversationId' AND NOT (t.trig -> 'pass') ? 'chatId' THEN 'chatId' ELSE p.key END,
                                        CASE WHEN p.value = '"conversationId"'::jsonb THEN '"chatId"'::jsonb ELSE p.value END), '{}'::jsonb)
                                 FROM jsonb_each(t.trig -> 'pass') AS p
                                WHERE NOT (p.key = 'conversationId' AND (t.trig -> 'pass') ? 'chatId')))
                             ELSE '{}'::jsonb END
                          || CASE WHEN t.trig ? 'filter' THEN jsonb_build_object('filter',
                               replace((t.trig -> 'filter')::text, 'stepResult.conversationId', 'stepResult.chatId')::jsonb)
                             ELSE '{}'::jsonb END
                        END ORDER BY t.ord)
                 FROM jsonb_array_elements(w.graph -> 'triggers') WITH ORDINALITY AS t(trig, ord)))
       WHERE jsonb_typeof(w.graph -> 'triggers') = 'array'
         AND jsonb_array_length(w.graph -> 'triggers') > 0
         AND ((w.graph -> 'triggers')::text LIKE '%%stepResult.conversationId%%'
              OR (w.graph -> 'triggers')::text LIKE '%%"conversationId"%%')
    $sql$, tbl);
  END LOOP;
END
$$;

-- rollback: reverse the rename and the key moves by hand, or restore the snapshot taken before the update.
