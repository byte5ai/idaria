-- Glossary rename: the fact check's summary in stored chat sessions.
--
-- A chat session is one JSON document under `/memories/chat-sessions/<id>.json`.
-- Each assistant message may carry the fact check's summary and the mark of a
-- withheld answer. The code now reads `factCheck` and `factCheckBlocked`
-- (formerly `verifier`, `verifierBlocked`), with no second read of the former
-- keys. Without this file a stored session would lose its badge, and a
-- withheld answer would be shown as an ordinary one.
--
--   messages[].verifier         -> messages[].factCheck
--   messages[].verifierBlocked  -> messages[].factCheckBlocked
--
-- The privacy receipt inside a message keeps its key `verifierEgress`: it is
-- the mirrored copy of a signed receipt and stays byte-compatible with it.
--
-- Idempotent: only documents that still carry a former key are read, a key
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
       AND (content LIKE '%"verifier"%' OR content LIKE '%"verifierBlocked"%')
  LOOP
    BEGIN
      doc := r.content::jsonb;
    EXCEPTION WHEN others THEN
      CONTINUE;
    END;
    CONTINUE WHEN jsonb_typeof(doc -> 'messages') IS DISTINCT FROM 'array';

    SELECT COALESCE(jsonb_agg(
             CASE WHEN jsonb_typeof(t.m) = 'object' THEN
               (t.m - 'verifier' - 'verifierBlocked')
               || CASE WHEN t.m ? 'verifier' AND NOT t.m ? 'factCheck'
                       THEN jsonb_build_object('factCheck', t.m -> 'verifier') ELSE '{}'::jsonb END
               || CASE WHEN t.m ? 'verifierBlocked' AND NOT t.m ? 'factCheckBlocked'
                       THEN jsonb_build_object('factCheckBlocked', t.m -> 'verifierBlocked') ELSE '{}'::jsonb END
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
