-- ── The code says "blueprint": rename the objects named after archetypes ──
--
-- Applied migration files are never edited, so the objects they created keep
-- the former word while the code now uses the product word (glossary, ADR
-- 0457). This file renames them, once, in the core series:
--
--   table      agent_archetypes                 -> agent_blueprints           (0070)
--   column     agents.archetype                 -> agents.blueprint           (0070)
--   column     agents.archetype_settings        -> agents.blueprint_settings  (0106)
--   constraints and indexes of both tables whose name carries "archetype"
--              (agent_archetypes_pkey, agent_archetypes_id_check,
--               agents_archetype_fkey, agents_archetype_settings_object_check)
--                                               -> the same name with "blueprint"
--   trigger    agents_archetype_immutable       -> agents_blueprint_immutable (0070)
--   function   agents_refuse_archetype_change() -> agents_refuse_blueprint_change()
--
-- and moves the stored values that name the concept:
--
--   conversation_reservations.holder_kind    'archetype_process'        -> 'blueprint_process'        (0073)
--   system_notice_outbox.code                'archetype_plugin_removed' -> 'blueprint_plugin_removed' (0109)
--   execution_scopes.end_reason              'archetype plugin removed' -> 'blueprint plugin removed' (0073)
--   conversation_reservations.release_reason 'archetype plugin removed' -> 'blueprint plugin removed' (0073)
--
-- Rows of the admin audit log keep their old action, actor and detail keys
-- (`agent.archetype_settings_change`, `system:archetype-plugin-uninstall`,
-- `archetype_schema`, …): audit history is not rewritten, new rows use the
-- new names.
--
-- PL/pgSQL bodies name a column as text, so a column rename does not reach
-- them. Two functions read `agents.archetype`: the immutability trigger
-- function (replaced here under its new name) and the default-agent refusal
-- of 0081 (re-created here with the new column; 0156 gives it its new name
-- and value).
--
-- The code matches two of these names as strings, so they change with it:
-- the constraint name `agents_blueprint_immutable` of the raised error and
-- `agents_blueprint_fkey` (an unregistered blueprint at agent creation).
--
-- Not reversible by an image rollback: a kernel older than this file reads
-- `agents.archetype` and `agent_archetypes` and fails on every agent read
-- (accepted residual risk).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; the value updates match only rows that still carry the old value.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names a renamed column cannot be re-applied after this one; that
-- covers 0070, which would otherwise re-create the old table, column and
-- trigger, and the later files that read the column):
-- renames-column: agents.archetype blueprint
-- renames-column: agents.archetype_settings blueprint_settings

DO $$
DECLARE
  r record;
  fn oid;
  -- Every lookup is pinned to the schema this file runs in: with a search
  -- path of several schemas a bare to_regclass() would find a table of the
  -- same name in a later one and read the rename as already done.
  here     text := quote_ident(current_schema()) || '.';
  agents   regclass := to_regclass(here || 'agents');
  registry regclass;
BEGIN
  -- Table.
  IF to_regclass(here || 'agent_archetypes') IS NOT NULL AND to_regclass(here || 'agent_blueprints') IS NULL THEN
    EXECUTE format('ALTER TABLE %s RENAME TO agent_blueprints', to_regclass(here || 'agent_archetypes'));
  END IF;
  registry := to_regclass(here || 'agent_blueprints');

  -- Columns.
  FOR r IN SELECT * FROM (VALUES ('archetype', 'blueprint'), ('archetype_settings', 'blueprint_settings')) AS t(old_name, new_name)
  LOOP
    IF EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = agents AND attname = r.old_name AND NOT attisdropped
    ) AND NOT EXISTS (
      SELECT 1 FROM pg_attribute WHERE attrelid = agents AND attname = r.new_name AND NOT attisdropped
    ) THEN
      EXECUTE format('ALTER TABLE %s RENAME COLUMN %I TO %I', agents, r.old_name, r.new_name);
    END IF;
  END LOOP;

  -- Constraints of both tables (a primary-key constraint takes its index
  -- with it).
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
      FROM pg_constraint c
     WHERE c.conrelid IN (agents, registry)
       AND c.conname LIKE '%archetype%'
       AND NOT EXISTS (
         SELECT 1 FROM pg_constraint n
          WHERE n.conrelid = c.conrelid AND n.conname = replace(c.conname, 'archetype', 'blueprint')
       )
  LOOP
    EXECUTE format('ALTER TABLE %s RENAME CONSTRAINT %I TO %I', r.tbl, r.conname, replace(r.conname, 'archetype', 'blueprint'));
  END LOOP;

  -- The remaining indexes of both tables.
  FOR r IN
    SELECT i.indexrelid::regclass AS idx, ic.relname
      FROM pg_index i
      JOIN pg_class ic ON ic.oid = i.indexrelid
     WHERE i.indrelid IN (agents, registry)
       AND ic.relname LIKE '%archetype%'
       AND to_regclass(here || quote_ident(replace(ic.relname, 'archetype', 'blueprint'))) IS NULL
  LOOP
    EXECUTE format('ALTER INDEX %s RENAME TO %I', r.idx, replace(r.relname, 'archetype', 'blueprint'));
  END LOOP;

  -- The old immutability trigger goes together with the function it runs, and
  -- only that one: a function is found through the search path, and one of
  -- the same name in another schema may still serve a table there.
  IF agents IS NOT NULL THEN
    SELECT tgfoid INTO fn FROM pg_trigger
     WHERE tgrelid = agents AND tgname = 'agents_archetype_immutable' AND NOT tgisinternal;
    IF FOUND THEN
      EXECUTE format('DROP TRIGGER agents_archetype_immutable ON %s', agents);
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgfoid = fn) THEN
        EXECUTE format('DROP FUNCTION %s', fn::regprocedure);
      END IF;
    END IF;
  END IF;
END
$$;

-- The blueprint of an agent is fixed at creation.
CREATE OR REPLACE FUNCTION agents_refuse_blueprint_change() RETURNS trigger AS $$
BEGIN
  IF NEW.blueprint IS DISTINCT FROM OLD.blueprint THEN
    RAISE EXCEPTION 'agents.blueprint is fixed at creation (agent %, % -> %)',
      OLD.slug, OLD.blueprint, NEW.blueprint
      USING ERRCODE = 'check_violation', CONSTRAINT = 'agents_blueprint_immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agents_blueprint_immutable ON agents;
CREATE TRIGGER agents_blueprint_immutable
  BEFORE UPDATE OF blueprint ON agents
  FOR EACH ROW EXECUTE FUNCTION agents_refuse_blueprint_change();

-- The default-agent refusal of 0081 reads the renamed column. Only while the
-- function still exists under this name: 0156 replaces it, and a second
-- application of this file must not bring it back.
DO $$
BEGIN
  IF to_regprocedure(quote_ident(current_schema()) || '.agent_default_entries_refuse_facilitator()') IS NOT NULL THEN
    EXECUTE $fn$
      CREATE OR REPLACE FUNCTION agent_default_entries_refuse_facilitator() RETURNS trigger AS $body$
      BEGIN
        IF NEW.agent_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM agents WHERE id = NEW.agent_id AND blueprint = 'facilitator'
        ) THEN
          RAISE EXCEPTION 'a facilitator cannot be a default agent (agent id %)', NEW.agent_id
            USING ERRCODE = 'check_violation', CONSTRAINT = 'default_agent_not_facilitator';
        END IF;
        RETURN NEW;
      END;
      $body$ LANGUAGE plpgsql
    $fn$;
  END IF;
END
$$;

COMMENT ON TABLE agent_blueprints IS
  'Registry of agent blueprints. `standard` is built in; an agent references exactly one and never switches.';
COMMENT ON COLUMN agents.blueprint IS
  'Blueprint of the agent (agent_blueprints.id). Fixed at creation (trigger agents_blueprint_immutable).';
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_attribute
     WHERE attrelid = to_regclass(quote_ident(current_schema()) || '.agents') AND attname = 'blueprint_settings' AND NOT attisdropped
  ) THEN
    COMMENT ON COLUMN agents.blueprint_settings IS
      'Per-agent settings of the agent''s blueprint, validated against the fields its blueprint plugin declares. Empty object = every field unset.';
  END IF;
END
$$;

-- Stored values. Each table is looked up in the schema this file runs in and
-- skipped when it is not there under this name (a later migration may rename
-- it; that one then owns the value).
DO $$
DECLARE
  here         text := quote_ident(current_schema()) || '.';
  reservations regclass := to_regclass(here || 'conversation_reservations');
  outbox       regclass := to_regclass(here || 'system_notice_outbox');
  scopes       regclass := to_regclass(here || 'execution_scopes');
  def          text;
BEGIN
  IF reservations IS NOT NULL THEN
    -- holder_kind: the CHECK lists the values, so it goes first. It comes back
    -- as it was, with the one value replaced, so a value another migration
    -- added or renamed stays.
    SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
     WHERE c.conrelid = reservations AND c.conname = 'conversation_reservations_holder_check';
    IF def IS NOT NULL AND position('archetype_process' IN def) > 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT conversation_reservations_holder_check', reservations);
      EXECUTE format('UPDATE %s SET holder_kind = %L WHERE holder_kind = %L', reservations, 'blueprint_process', 'archetype_process');
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT conversation_reservations_holder_check %s',
        reservations, replace(def, 'archetype_process', 'blueprint_process'));
    END IF;
    -- The reason an uninstall wrote when it released reservations.
    EXECUTE format('UPDATE %s SET release_reason = %L WHERE release_reason = %L', reservations, 'blueprint plugin removed', 'archetype plugin removed');
  END IF;
  IF outbox IS NOT NULL THEN
    -- A notice still owed is rendered and matched by its code.
    EXECUTE format('UPDATE %s SET code = %L WHERE code = %L', outbox, 'blueprint_plugin_removed', 'archetype_plugin_removed');
  END IF;
  IF scopes IS NOT NULL THEN
    EXECUTE format('UPDATE %s SET end_reason = %L WHERE end_reason = %L', scopes, 'blueprint plugin removed', 'archetype plugin removed');
  END IF;
END
$$;
