-- Glossary rename: the fact check's tables and usage label.
--
-- The check of an answer before it goes out is the "fact check" (formerly the
-- answer verifier). Applied migration files are never edited, so the tables
-- 0012 created keep the former word while the code now reads and writes the
-- new names. This file renames them, once:
--
--   table  verifier_verdicts        -> fact_check_verdicts        (0012, 0034)
--   table  verifier_contradictions  -> fact_check_contradictions  (0012)
--   their sequences, primary keys and indexes whose name carries "verifier"
--                                   -> the same name with "fact_check"
--
-- and moves the usage label the fact check's model calls are recorded under,
-- so the usage page shows one series, not two:
--
--   token_usage.source  'verifier'  -> 'fact-check'               (0028)
--
-- The core counterpart is migrations/0157_privacy_shield_fact_check.sql.
--
-- Not reversible by an image rollback: a kernel older than this file writes
-- its verdicts to `verifier_verdicts` and fails (accepted residual risk, see
-- docs/upgrading.md).
--
-- Idempotent: a rename runs only while the former name exists and the new one
-- does not. When this file is applied a second time after 0012 ran again (the
-- schema CI re-apply pass), 0012 has re-created the former tables empty next
-- to the renamed ones: an EMPTY former table is dropped, one that holds rows is
-- never touched.

DO $$
DECLARE
  r      record;
  here   text := quote_ident(current_schema()) || '.';
  pair   record;
  former regclass;
  n      bigint;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('verifier_verdicts',       'fact_check_verdicts'),
      ('verifier_contradictions', 'fact_check_contradictions')
    ) AS p(old_name, new_name)
  LOOP
    former := to_regclass(here || pair.old_name);
    CONTINUE WHEN former IS NULL;
    IF to_regclass(here || pair.new_name) IS NULL THEN
      EXECUTE format('ALTER TABLE %s RENAME TO %I', former, pair.new_name);
    ELSE
      EXECUTE format('SELECT count(*) FROM %s', former) INTO n;
      IF n = 0 THEN
        EXECUTE format('DROP TABLE %s', former);
      ELSE
        RAISE NOTICE '0043: % still holds % row(s) next to %, left in place', pair.old_name, n, pair.new_name;
      END IF;
    END IF;
  END LOOP;

  -- Primary keys of the renamed tables (the constraint takes its index along).
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
      FROM pg_constraint c
     WHERE c.conrelid IN (to_regclass(here || 'fact_check_verdicts'), to_regclass(here || 'fact_check_contradictions'))
       AND c.conname LIKE '%verifier%'
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, replace(r.conname, 'verifier', 'fact_check'));
  END LOOP;

  -- Indexes and sequences of the renamed tables that still carry the word.
  FOR r IN
    SELECT c.oid::regclass AS rel, c.relname, c.relkind
      FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = current_schema()
       AND c.relname LIKE '%verifier%'
       AND (
         (c.relkind = 'i' AND EXISTS (
            SELECT 1 FROM pg_index i
             WHERE i.indexrelid = c.oid
               AND i.indrelid IN (to_regclass(here || 'fact_check_verdicts'), to_regclass(here || 'fact_check_contradictions'))))
         OR
         (c.relkind = 'S' AND EXISTS (
            SELECT 1 FROM pg_depend d
             WHERE d.objid = c.oid AND d.deptype IN ('a', 'i')
               AND d.refobjid IN (to_regclass(here || 'fact_check_verdicts'), to_regclass(here || 'fact_check_contradictions'))))
       )
       AND to_regclass(here || replace(c.relname, 'verifier', 'fact_check')) IS NULL
  LOOP
    IF r.relkind = 'i' THEN
      EXECUTE format('ALTER INDEX %s RENAME TO %I', r.rel, replace(r.relname, 'verifier', 'fact_check'));
    ELSE
      EXECUTE format('ALTER SEQUENCE %s RENAME TO %I', r.rel, replace(r.relname, 'verifier', 'fact_check'));
    END IF;
  END LOOP;

  IF to_regclass(here || 'token_usage') IS NOT NULL THEN
    EXECUTE format('UPDATE %s SET source = %L WHERE source = %L', to_regclass(here || 'token_usage'), 'fact-check', 'verifier');
  END IF;
END $$;

-- rollback (manual, with the older image): rename the two tables back;
-- UPDATE token_usage SET source = 'verifier' WHERE source = 'fact-check';
