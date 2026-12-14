-- Glossary rename: the fast lane's decision in stored chat sessions.
--
-- A chat session is one JSON document under `/memories/chat-sessions/<id>.json`.
-- An assistant message the fast lane answered carries how that was decided.
-- The code reads and validates `fastLaneDecision` (formerly
-- `fastPathDecision`), with no second read of the former key, and the schema
-- of a saved session drops keys it does not know. Without this file a stored
-- session would lose the "how was this decided" detail, and the next save
-- would remove the former key for good.
--
--   messages[].fastPathDecision -> messages[].fastLaneDecision
--
-- Idempotent: only documents that still carry the former key are read, a key
-- already present under the new name wins, and a document that is not valid
-- JSON is left as it is.

DO $$
DECLARE
  r    record;
  doc  jsonb;
  msgs jsonb;
  body text;
BEGIN
  FOR r IN
    SELECT virtual_path, content
      FROM memory_files
     WHERE virtual_path LIKE '/memories/chat-sessions/%.json'
       AND content LIKE '%"fastPathDecision"%'
  LOOP
    BEGIN
      doc := r.content::jsonb;
    EXCEPTION WHEN others THEN
      CONTINUE;
    END;
    CONTINUE WHEN jsonb_typeof(doc -> 'messages') IS DISTINCT FROM 'array';

    SELECT COALESCE(jsonb_agg(
             CASE WHEN jsonb_typeof(t.m) = 'object' THEN
               (t.m - 'fastPathDecision')
               || CASE WHEN t.m ? 'fastPathDecision' AND NOT t.m ? 'fastLaneDecision'
                       THEN jsonb_build_object('fastLaneDecision', t.m -> 'fastPathDecision') ELSE '{}'::jsonb END
             ELSE t.m END
             ORDER BY t.ord), '[]'::jsonb)
      INTO msgs
      FROM jsonb_array_elements(doc -> 'messages') WITH ORDINALITY AS t(m, ord);

    body := jsonb_set(doc, '{messages}', msgs)::text;
    CONTINUE WHEN body = doc::text;
    UPDATE memory_files
       SET content = body, size_bytes = octet_length(body)
     WHERE virtual_path = r.virtual_path;
  END LOOP;
END $$;
