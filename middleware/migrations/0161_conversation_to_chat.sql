-- ── Wave R3 — the code says "chat": rename the objects named after conversations ──
--
-- Applied migration files are never edited, so the objects they created keep
-- the former word while the code now uses the product word (glossary: the
-- place people and agents talk in is a chat). This file renames them, once,
-- in the core series. The knowledge-graph, Conductor and routines series have
-- their own file (0044, 0024, 0015).
--
-- Tables (each with its constraints, indexes and sequence whose name carries
-- the former word; `conversation` becomes `chat` in every name):
--
--   observed_conversation_invites       -> observed_chat_invites        (0048)
--   conversation_message_subscriptions  -> chat_message_subscriptions   (0068)
--   conversation_message_events         -> chat_message_events          (0068)
--   conversation_process_messages       -> chat_process_messages        (0075)
--   conversation_reservations           -> chat_reservations            (0073)
--   conversation_link_requests          -> chat_link_requests           (0107)
--   conversation_team_invites           -> chat_team_invites            (0130)
--   conversation_agent_presence         -> chat_agent_presence          (0133)
--   conversation_room_access            -> chat_room_access             (0135)
--
-- Columns:
--
--   <the nine tables above>.conversation_id              -> chat_id
--   agent_selections.conversation_key                    -> chat_key          (0082)
--   open_card_questions.conversation_id                  -> chat_id           (0101)
--   agent_recipient_grants.conversation_id               -> chat_id           (0108)
--   system_notice_outbox.conversation_id                 -> chat_id           (0109)
--   credential_ask_deliveries.conversation_ref           -> chat_ref          (0125)
--   operator_direct_sends.conversation_id                -> chat_id           (0140)
--   attachment_scope_bindings.channel_conversation_id    -> channel_chat_id   (0148)
--   memory_purge_audit.conversation_deleted              -> chat_history_deleted
--     (created by the kernel at runtime, services/memoryPurgeAudit.ts; renamed
--      here when the table exists, so the store's ADD COLUMN IF NOT EXISTS
--      does not add a second, empty counter beside the old one)
--
-- Index open_card_questions_conversation_idx -> open_card_questions_chat_idx.
--
-- Trigger conversation_message_subscriptions_notify and its function
-- notify_conversation_message_subscriptions_changed() are replaced by
-- chat_message_subscriptions_notify / notify_chat_message_subscriptions_changed(),
-- which notifies the channel 'chat_message_subscriptions_changed' (the kernel
-- LISTENs on the new name, channels/chatMessages/wiring.ts).
--
-- Stored values that name the concept:
--
--   agent_triggers.context_kind, agent_trigger_context_activity.context_kind
--                                  'conversation' -> 'chat' (+ the CHECK)   (0093)
--   agent_triggers.target          {"kind":"conversation"} -> {"kind":"chat"}
--   agent_triggers.event_id        conversation.message.created | conversation.members.added
--                                  | conversation.members.removed -> chat.…
--   agent_triggers.event_filter    predicate paths ctx.conversationId -> ctx.chatId
--   agent_triggers.actions         placeholder event.conversationId -> event.chatId
--   execution_scopes.targets, execution_authorizations.target
--                                  {"kind":"conversation","conversationId":…}
--                                  -> {"kind":"chat","chatId":…}             (0073)
--   agent_recipient_grants.delivery_ref, agent_triggers.delivery_ref,
--   agent_triggers.target.ref, credential_ask_deliveries.chat_ref
--                                  the kernel's own reference shapes
--                                  {"conversationId":…} and
--                                  {"kind":"channel","channelId":…,"conversationId":…}
--                                  -> key chatId. A channel's own reference
--                                  (a Bot Framework reference with its
--                                  "conversation" object, any other shape a
--                                  channel plugin wrote) is not touched.
--   agent_plugins.config           ai_disclosure_frequency 'per_conversation' -> 'per_chat'
--
-- Not rewritten: rows of agent_trigger_audit and of the admin audit log
-- (history), and turn_receipts (hash-chained).
--
-- The code matches two constraint/index names of chat_message_events as
-- strings (`chat_message_events_dedupe_uq`, `chat_message_events_revision_uq`,
-- channels/chatMessages/pgStore.ts); they are renamed with the table.
--
-- Not reversible by an image rollback: a kernel older than this file reads the
-- old names and fails on its first query (accepted residual risk; take a
-- database snapshot before the update, docs/upgrading.md).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; the value updates match only rows that still carry the old value.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names a renamed table or column cannot be re-applied after this one: it
-- would re-create the old table beside the renamed one, or fail on the column):
-- renames-table: observed_conversation_invites observed_chat_invites
-- renames-table: conversation_message_subscriptions chat_message_subscriptions
-- renames-table: conversation_message_events chat_message_events
-- renames-table: conversation_process_messages chat_process_messages
-- renames-table: conversation_reservations chat_reservations
-- renames-table: conversation_link_requests chat_link_requests
-- renames-table: conversation_team_invites chat_team_invites
-- renames-table: conversation_agent_presence chat_agent_presence
-- renames-table: conversation_room_access chat_room_access
-- renames-column: agent_selections.conversation_key chat_key
-- renames-column: agent_recipient_grants.conversation_id chat_id
-- renames-column: system_notice_outbox.conversation_id chat_id
-- renames-column: operator_direct_sends.conversation_id chat_id
-- renames-column: open_card_questions.conversation_id chat_id
-- renames-column: credential_ask_deliveries.conversation_ref chat_ref
-- renames-column: attachment_scope_bindings.channel_conversation_id channel_chat_id

DO $$
DECLARE
  r record;
  t text;
  pair text[];
  -- Every lookup is pinned to the schema this file runs in: with a search
  -- path of several schemas a bare to_regclass() would find a table of the
  -- same name in a later one and read the rename as already done.
  here text := quote_ident(current_schema()) || '.';
  renamed_tables text[] := ARRAY[
    'observed_conversation_invites',
    'conversation_message_subscriptions',
    'conversation_message_events',
    'conversation_process_messages',
    'conversation_reservations',
    'conversation_link_requests',
    'conversation_team_invites',
    'conversation_agent_presence',
    'conversation_room_access'
  ];
  -- table, old column, new column. A table that does not exist is skipped:
  -- `operator_direct_sends` is listed under both names because the same wave
  -- renames that table in an earlier file of this series.
  renamed_columns text[][] := ARRAY[
    ARRAY['observed_chat_invites', 'conversation_id', 'chat_id'],
    ARRAY['chat_message_subscriptions', 'conversation_id', 'chat_id'],
    ARRAY['chat_process_messages', 'conversation_id', 'chat_id'],
    ARRAY['chat_reservations', 'conversation_id', 'chat_id'],
    ARRAY['chat_link_requests', 'conversation_id', 'chat_id'],
    ARRAY['chat_team_invites', 'conversation_id', 'chat_id'],
    ARRAY['chat_agent_presence', 'conversation_id', 'chat_id'],
    ARRAY['chat_room_access', 'conversation_id', 'chat_id'],
    ARRAY['agent_selections', 'conversation_key', 'chat_key'],
    ARRAY['open_card_questions', 'conversation_id', 'chat_id'],
    ARRAY['agent_recipient_grants', 'conversation_id', 'chat_id'],
    ARRAY['system_notice_outbox', 'conversation_id', 'chat_id'],
    ARRAY['credential_ask_deliveries', 'conversation_ref', 'chat_ref'],
    ARRAY['operator_direct_sends', 'conversation_id', 'chat_id'],
    ARRAY['admin_direct_sends', 'conversation_id', 'chat_id'],
    ARRAY['attachment_scope_bindings', 'channel_conversation_id', 'channel_chat_id'],
    ARRAY['memory_purge_audit', 'conversation_deleted', 'chat_history_deleted']
  ];
  tbl regclass;
BEGIN
  -- Tables.
  FOREACH t IN ARRAY renamed_tables LOOP
    IF to_regclass(here || t) IS NOT NULL AND to_regclass(here || replace(t, 'conversation', 'chat')) IS NULL THEN
      EXECUTE format('ALTER TABLE %s RENAME TO %I', to_regclass(here || t), replace(t, 'conversation', 'chat'));
    END IF;
  END LOOP;

  -- Columns.
  FOREACH pair SLICE 1 IN ARRAY renamed_columns LOOP
    tbl := to_regclass(here || pair[1]);
    IF tbl IS NOT NULL
       AND EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = tbl AND attname = pair[2] AND NOT attisdropped)
       AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = tbl AND attname = pair[3] AND NOT attisdropped)
    THEN
      EXECUTE format('ALTER TABLE %s RENAME COLUMN %I TO %I', tbl, pair[2], pair[3]);
    END IF;
  END LOOP;

  -- Constraints of the renamed tables (a primary-key or unique constraint
  -- takes its index with it).
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
      FROM pg_constraint c
      JOIN pg_class rel ON rel.oid = c.conrelid
     WHERE rel.relnamespace = current_schema()::regnamespace
       AND rel.relname = ANY (SELECT replace(x, 'conversation', 'chat') FROM unnest(renamed_tables) AS x)
       AND c.conname LIKE '%conversation%'
       AND NOT EXISTS (
         SELECT 1 FROM pg_constraint n
          WHERE n.conrelid = c.conrelid AND n.conname = replace(c.conname, 'conversation', 'chat')
       )
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, replace(r.conname, 'conversation', 'chat'));
  END LOOP;

  -- The remaining indexes of the renamed tables, and the one index of
  -- open_card_questions that carries the word.
  FOR r IN
    SELECT i.indexrelid::regclass AS idx, ic.relname
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
      JOIN pg_class rel ON rel.oid = i.indrelid
     WHERE rel.relnamespace = current_schema()::regnamespace
       AND (
         rel.relname = ANY (SELECT replace(x, 'conversation', 'chat') FROM unnest(renamed_tables) AS x)
         OR ic.relname = 'open_card_questions_conversation_idx'
       )
       AND ic.relname LIKE '%conversation%'
       AND to_regclass(here || quote_ident(replace(ic.relname, 'conversation', 'chat'))) IS NULL
  LOOP
    EXECUTE format('ALTER INDEX %s RENAME TO %I', r.idx, replace(r.relname, 'conversation', 'chat'));
  END LOOP;

  -- Sequences owned by a column of a renamed table.
  FOR r IN
    SELECT s.oid::regclass AS seq, s.relname
      FROM pg_class s
      JOIN pg_depend d ON d.objid = s.oid AND d.deptype IN ('a', 'i')
      JOIN pg_class rel ON rel.oid = d.refobjid
     WHERE s.relkind = 'S'
       AND rel.relnamespace = current_schema()::regnamespace
       AND rel.relname = ANY (SELECT replace(x, 'conversation', 'chat') FROM unnest(renamed_tables) AS x)
       AND s.relname LIKE '%conversation%'
       AND to_regclass(here || quote_ident(replace(s.relname, 'conversation', 'chat'))) IS NULL
  LOOP
    EXECUTE format('ALTER SEQUENCE %s RENAME TO %I', r.seq, replace(r.relname, 'conversation', 'chat'));
  END LOOP;
END
$$;

-- The wake-up for the in-memory subscription cache of every machine. The
-- function body names the NOTIFY channel, so it is created under the new name
-- and the old trigger and function go.
CREATE OR REPLACE FUNCTION notify_chat_message_subscriptions_changed() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('chat_message_subscriptions_changed', '');
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  here text := quote_ident(current_schema()) || '.';
  subscriptions regclass := to_regclass(here || 'chat_message_subscriptions');
BEGIN
  IF subscriptions IS NOT NULL THEN
    EXECUTE format('DROP TRIGGER IF EXISTS conversation_message_subscriptions_notify ON %s', subscriptions);
    EXECUTE format('DROP TRIGGER IF EXISTS chat_message_subscriptions_notify ON %s', subscriptions);
    EXECUTE format(
      'CREATE TRIGGER chat_message_subscriptions_notify AFTER INSERT OR UPDATE OR DELETE ON %s '
      'FOR EACH ROW EXECUTE FUNCTION %snotify_chat_message_subscriptions_changed()',
      subscriptions,
      here
    );
  END IF;
  IF to_regprocedure(here || 'notify_conversation_message_subscriptions_changed()') IS NOT NULL THEN
    EXECUTE format('DROP FUNCTION %snotify_conversation_message_subscriptions_changed()', here);
  END IF;
END
$$;

-- The stored values. Every step runs only where its table exists in this
-- schema, so the file also applies to a database that holds a part of the
-- series (the pg tests build such schemas); on an instance every table exists.
DO $$
DECLARE
  here text := quote_ident(current_schema()) || '.';
  triggers regclass := to_regclass(here || 'agent_triggers');
  definition text;
BEGIN
  -- agent_triggers.context_kind: the CHECK lists the values, so it is rebuilt
  -- around the update. Its definition is read from the catalog and only the
  -- one value is exchanged, so a value another file of this wave renamed stays
  -- as that file left it.
  IF triggers IS NOT NULL THEN
    SELECT pg_get_constraintdef(c.oid) INTO definition
      FROM pg_constraint c
     WHERE c.conrelid = triggers AND c.conname = 'agent_triggers_context_check';
    IF definition IS NOT NULL AND definition LIKE '%''conversation''%' THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT agent_triggers_context_check', triggers);
      EXECUTE format('UPDATE %s SET context_kind = ''chat'' WHERE context_kind = ''conversation''', triggers);
      EXECUTE format(
        'ALTER TABLE %s ADD CONSTRAINT agent_triggers_context_check %s',
        triggers,
        replace(definition, '''conversation''', '''chat''')
      );
    END IF;

    UPDATE agent_triggers
       SET target = jsonb_set(target, '{kind}', '"chat"'::jsonb)
     WHERE target ->> 'kind' = 'conversation';

    -- Only the three events the kernel itself emits; an event id a plugin
    -- chose is the plugin's.
    UPDATE agent_triggers
       SET event_id = 'chat.' || substr(event_id, length('conversation.') + 1)
     WHERE event_id IN ('conversation.message.created', 'conversation.members.added', 'conversation.members.removed');

    UPDATE agent_triggers
       SET event_filter = replace(replace(event_filter::text, 'ctx.conversationId', 'ctx.chatId'), 'stepResult.conversationId', 'stepResult.chatId')::jsonb
     WHERE event_filter::text LIKE '%.conversationId%';

    UPDATE agent_triggers
       SET actions = replace(actions::text, 'event.conversationId', 'event.chatId')::jsonb
     WHERE actions::text LIKE '%event.conversationId%';

    -- The kernel's own reference shapes (see the header).
    UPDATE agent_triggers
       SET delivery_ref = (delivery_ref - 'conversationId') || jsonb_build_object('chatId', delivery_ref -> 'conversationId')
     WHERE jsonb_typeof(delivery_ref) = 'object'
       AND delivery_ref ? 'conversationId' AND NOT delivery_ref ? 'chatId'
       AND (delivery_ref ->> 'kind' = 'channel' OR delivery_ref = jsonb_build_object('conversationId', delivery_ref -> 'conversationId'));

    UPDATE agent_triggers
       SET target = jsonb_set(
             target,
             '{ref}',
             ((target -> 'ref') - 'conversationId') || jsonb_build_object('chatId', target -> 'ref' -> 'conversationId')
           )
     WHERE jsonb_typeof(target -> 'ref') = 'object'
       AND (target -> 'ref') ? 'conversationId' AND NOT (target -> 'ref') ? 'chatId'
       AND (
         target -> 'ref' ->> 'kind' = 'channel'
         OR target -> 'ref' = jsonb_build_object('conversationId', target -> 'ref' -> 'conversationId')
       );
  END IF;

  -- The activity rows are keyed (context_kind, context_id). A chat that was
  -- heard under both names between two runs of this file keeps the newer row.
  IF to_regclass(here || 'agent_trigger_context_activity') IS NOT NULL THEN
    DELETE FROM agent_trigger_context_activity old
     WHERE old.context_kind = 'conversation'
       AND EXISTS (
         SELECT 1 FROM agent_trigger_context_activity new
          WHERE new.context_kind = 'chat' AND new.context_id = old.context_id
       );
    UPDATE agent_trigger_context_activity SET context_kind = 'chat' WHERE context_kind = 'conversation';
  END IF;

  -- Execution scopes: the targets a scope may act on, and the target of each
  -- authorization. A held reservation is matched against these by containment
  -- (execution/linkedChatStore.ts), so an old-shaped target would no longer
  -- match the chat it names.
  IF to_regclass(here || 'execution_scopes') IS NOT NULL THEN
    UPDATE execution_scopes
       SET targets = (
         SELECT COALESCE(
           jsonb_agg(
             CASE
               WHEN e ->> 'kind' = 'conversation' AND e ? 'conversationId'
                 THEN (e - 'conversationId') || jsonb_build_object('kind', 'chat', 'chatId', e -> 'conversationId')
               WHEN e ->> 'kind' = 'conversation'
                 THEN e || jsonb_build_object('kind', 'chat')
               ELSE e
             END
             ORDER BY ord
           ),
           '[]'::jsonb
         )
         FROM jsonb_array_elements(targets) WITH ORDINALITY AS item (e, ord)
       )
     WHERE jsonb_typeof(targets) = 'array' AND targets @> '[{"kind":"conversation"}]'::jsonb;
  END IF;

  IF to_regclass(here || 'execution_authorizations') IS NOT NULL THEN
    UPDATE execution_authorizations
       SET target = CASE
             WHEN target ? 'conversationId'
               THEN (target - 'conversationId') || jsonb_build_object('kind', 'chat', 'chatId', target -> 'conversationId')
             ELSE target || jsonb_build_object('kind', 'chat')
           END
     WHERE target ->> 'kind' = 'conversation';
  END IF;

  IF to_regclass(here || 'agent_recipient_grants') IS NOT NULL THEN
    UPDATE agent_recipient_grants
       SET delivery_ref = (delivery_ref - 'conversationId') || jsonb_build_object('chatId', delivery_ref -> 'conversationId')
     WHERE jsonb_typeof(delivery_ref) = 'object'
       AND delivery_ref ? 'conversationId' AND NOT delivery_ref ? 'chatId'
       AND (delivery_ref ->> 'kind' = 'channel' OR delivery_ref = jsonb_build_object('conversationId', delivery_ref -> 'conversationId'));
  END IF;

  IF to_regclass(here || 'credential_ask_deliveries') IS NOT NULL THEN
    UPDATE credential_ask_deliveries
       SET chat_ref = (chat_ref - 'conversationId') || jsonb_build_object('chatId', chat_ref -> 'conversationId')
     WHERE jsonb_typeof(chat_ref) = 'object'
       AND chat_ref ? 'conversationId' AND NOT chat_ref ? 'chatId'
       AND (chat_ref ->> 'kind' = 'channel' OR chat_ref = jsonb_build_object('conversationId', chat_ref -> 'conversationId'));
  END IF;

  -- An occurrence that waits to fire carries the event payload it was queued
  -- with; the actions of its trigger read `event.chatId` now (above), so a
  -- payload queued before the update would fire without its chat.
  IF to_regclass(here || 'agent_trigger_occurrences') IS NOT NULL THEN
    UPDATE agent_trigger_occurrences
       SET payload = (payload - 'conversationId') || jsonb_build_object('chatId', payload -> 'conversationId')
     WHERE state IN ('pending', 'leased')
       AND jsonb_typeof(payload) = 'object'
       AND payload ? 'conversationId' AND NOT payload ? 'chatId';
  END IF;

  -- A persisted invite keeps its payload: `invite` is the serialised
  -- `ObservedInvite`, whose key for the chat is `chatId` now. Hydration at
  -- boot drops a row whose payload does not name the chat of its key columns,
  -- so an invite of the old key would be lost and a message subscription for
  -- that group chat refused until the bot hears a new message there.
  IF to_regclass(here || 'observed_chat_invites') IS NOT NULL THEN
    UPDATE observed_chat_invites
       SET invite = (invite - 'conversationId') || jsonb_build_object('chatId', invite -> 'conversationId')
     WHERE jsonb_typeof(invite) = 'object'
       AND invite ? 'conversationId' AND NOT invite ? 'chatId';
  END IF;

  -- An open card question posted as text keeps its card: the people a
  -- question may name are `candidates: 'chat_members'` now (plugin-api
  -- `QuestionCard`), and an open card of the old value would no longer parse.
  IF to_regclass(here || 'open_card_questions') IS NOT NULL THEN
    UPDATE open_card_questions
       SET card = replace(card::text, '"candidates": "conversation_members"', '"candidates": "chat_members"')::jsonb
     WHERE card::text LIKE '%"candidates": "conversation_members"%';
  END IF;

  -- A per-agent plugin configuration that carries the retired frequency value.
  -- (The instance-wide configuration lives in installed.json and is moved at
  -- boot, plugins/chatStoredConfig.ts.)
  IF to_regclass(here || 'agent_plugins') IS NOT NULL THEN
    UPDATE agent_plugins
       SET config = jsonb_set(config, '{ai_disclosure_frequency}', '"per_chat"'::jsonb)
     WHERE config ->> 'ai_disclosure_frequency' = 'per_conversation';
  END IF;
END
$$;

-- rollback: no automatic way back. Restore the snapshot taken before the
-- update, or reverse each rename and value by hand (every step above is a
-- pure rename or a value exchange; nothing is dropped but the notify function,
-- which 0068 re-creates).
