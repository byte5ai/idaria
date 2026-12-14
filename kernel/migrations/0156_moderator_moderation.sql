-- ── The code says "moderator" and "moderation": move the stored names ──────
--
-- The blueprint the kernel seeds next to `standard` was called `facilitator`
-- and its process a `facilitation`. The code now uses the product words
-- (glossary, ADR 0456). No table or column carries the old word; what does:
--
--   agent_blueprints.id / agents.blueprint   'facilitator'  -> 'moderator'   (0070)
--   function   agent_default_entries_refuse_facilitator()
--                                        -> agent_default_entries_refuse_moderator() (0081)
--   trigger    agent_default_entries_not_facilitator
--                                        -> agent_default_entries_not_moderator      (0081)
--   raised constraint name  default_agent_not_facilitator -> default_agent_not_moderator
--   agent_triggers.context_kind and
--   agent_trigger_context_activity.context_kind  'facilitation' -> 'moderation' (0093)
--   agent_identities.composed_prompt / composed_prompts: the neutrality
--     contract that closes a moderator's identity, in the three sentences
--     that named the old words
--
-- `execution_scopes.purpose = 'moderation'` exists already and stays: a
-- moderation is the process, `moderation` one of its purposes.
--
-- Not touched: the plugin id `@idaria/agent-facilitator` (it keys installed
-- state, grants, vault scopes and the plugin's schema `plg_idaria_agent_facilitator`,
-- so `agent_blueprints.source` keeps it), and rows of the admin audit log
-- (`conductor.facilitation_terminate`, `"archetype":"facilitator"` in details).
--
-- `agents.blueprint` is fixed at creation (trigger `agents_blueprint_immutable`)
-- and references `agent_blueprints` without ON UPDATE CASCADE. So the new row
-- is inserted with the old row's source, the trigger is dropped and re-created
-- around the update of the agents (tombstones included), and the old row goes
-- last.
--
-- Not reversible by an image rollback: a kernel older than this file knows no
-- blueprint `moderator` and grants such an agent nothing (accepted residual
-- risk).
--
-- Idempotent: every step matches only what still carries the old name.

DO $$
DECLARE
  fn oid;
  def text;
  -- Pinned to the schema this file runs in (see 0155).
  here      text := quote_ident(current_schema()) || '.';
  agents    regclass := to_regclass(here || 'agents');
  registry  regclass := to_regclass(here || 'agent_blueprints');
  defaults  regclass := to_regclass(here || 'agent_default_entries');
  triggers  regclass := to_regclass(here || 'agent_triggers');
  activity  regclass := to_regclass(here || 'agent_trigger_context_activity');
  identity  regclass := to_regclass(here || 'agent_identities');
  moved     boolean;
BEGIN
  -- 1. The blueprint id.
  EXECUTE format('SELECT EXISTS (SELECT 1 FROM %s WHERE id = %L)', registry, 'facilitator') INTO moved;
  IF moved THEN
    EXECUTE format(
      'INSERT INTO %s (id, source, created_at) SELECT %L, source, created_at FROM %s WHERE id = %L ON CONFLICT (id) DO NOTHING',
      registry, 'moderator', registry, 'facilitator');
    EXECUTE format('DROP TRIGGER IF EXISTS agents_blueprint_immutable ON %s', agents);
    EXECUTE format('UPDATE %s SET blueprint = %L WHERE blueprint = %L', agents, 'moderator', 'facilitator');
    EXECUTE format(
      'CREATE TRIGGER agents_blueprint_immutable BEFORE UPDATE OF blueprint ON %s FOR EACH ROW EXECUTE FUNCTION agents_refuse_blueprint_change()',
      agents);
    EXECUTE format('DELETE FROM %s WHERE id = %L', registry, 'facilitator');
  END IF;

  -- 2. The default-agent refusal: the old trigger goes together with the
  -- function it runs, and only that one (a function of the same name in
  -- another schema may still serve a table there).
  IF defaults IS NOT NULL THEN
    SELECT tgfoid INTO fn FROM pg_trigger
     WHERE tgrelid = defaults AND tgname = 'agent_default_entries_not_facilitator' AND NOT tgisinternal;
    IF FOUND THEN
      EXECUTE format('DROP TRIGGER agent_default_entries_not_facilitator ON %s', defaults);
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgfoid = fn) THEN
        EXECUTE format('DROP FUNCTION %s', fn::regprocedure);
      END IF;
    END IF;
  END IF;

  -- 3. Trigger contexts. The CHECK lists the values, so it goes first; it
  -- comes back as it was, with the one value replaced.
  IF triggers IS NOT NULL THEN
    SELECT pg_get_constraintdef(c.oid) INTO def FROM pg_constraint c
     WHERE c.conrelid = triggers AND c.conname = 'agent_triggers_context_check';
    IF def IS NOT NULL AND position('facilitation' IN def) > 0 THEN
      EXECUTE format('ALTER TABLE %s DROP CONSTRAINT agent_triggers_context_check', triggers);
      EXECUTE format('UPDATE %s SET context_kind = %L WHERE context_kind = %L', triggers, 'moderation', 'facilitation');
      EXECUTE format('ALTER TABLE %s ADD CONSTRAINT agent_triggers_context_check %s',
        triggers, replace(def, 'facilitation', 'moderation'));
    END IF;
  END IF;
  IF activity IS NOT NULL THEN
    -- (context_kind, context_id) is the key: a row that already exists under
    -- the new value wins, the old one goes.
    EXECUTE format(
      'DELETE FROM %s o WHERE o.context_kind = %L AND EXISTS (SELECT 1 FROM %s n WHERE n.context_kind = %L AND n.context_id = o.context_id)',
      activity, 'facilitation', activity, 'moderation');
    EXECUTE format('UPDATE %s SET context_kind = %L WHERE context_kind = %L', activity, 'moderation', 'facilitation');
  END IF;

  -- 4. Stored identity prompts. The neutrality contract closes a moderator's
  -- composed prompt and is recognised by its exact text; a prompt that kept
  -- the old sentences would get the new contract appended next to the old
  -- one. The three sentences that changed are replaced, in the primary text
  -- and in the per-family map (none of them holds a character JSON escapes).
  IF identity IS NOT NULL THEN
    EXECUTE format(
      $q$UPDATE %s
            SET composed_prompt = replace(replace(replace(composed_prompt,
                  'You are a facilitator. You moderate; you serve no single person or team.',
                  'You are a moderator. You moderate; you serve no single person or team.'),
                  'Keep no private channel to anyone about the facilitation.',
                  'Keep no private channel to anyone about the moderation.'),
                  'answers or tasks outside a facilitation, decline in a friendly way',
                  'answers or tasks outside a moderation, decline in a friendly way')
          WHERE composed_prompt LIKE '%%## Neutrality contract (fixed, takes precedence)%%'
            AND composed_prompt LIKE '%%facilitat%%'$q$,
      identity);
    EXECUTE format(
      $q$UPDATE %s
            SET composed_prompts = replace(replace(replace(composed_prompts::text,
                  'You are a facilitator. You moderate; you serve no single person or team.',
                  'You are a moderator. You moderate; you serve no single person or team.'),
                  'Keep no private channel to anyone about the facilitation.',
                  'Keep no private channel to anyone about the moderation.'),
                  'answers or tasks outside a facilitation, decline in a friendly way',
                  'answers or tasks outside a moderation, decline in a friendly way')::jsonb
          WHERE composed_prompts::text LIKE '%%## Neutrality contract (fixed, takes precedence)%%'
            AND composed_prompts::text LIKE '%%facilitat%%'$q$,
      identity);
  END IF;
END
$$;

-- A moderator has no default-agent role: it is reached through its own
-- identity or not at all.
CREATE OR REPLACE FUNCTION agent_default_entries_refuse_moderator() RETURNS trigger AS $$
BEGIN
  IF NEW.agent_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM agents WHERE id = NEW.agent_id AND blueprint = 'moderator'
  ) THEN
    RAISE EXCEPTION 'a moderator cannot be a default agent (agent id %)', NEW.agent_id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'default_agent_not_moderator';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS agent_default_entries_not_moderator ON agent_default_entries;
CREATE TRIGGER agent_default_entries_not_moderator
  BEFORE INSERT OR UPDATE OF agent_id ON agent_default_entries
  FOR EACH ROW EXECUTE FUNCTION agent_default_entries_refuse_moderator();

-- A second application of the whole series (schema CI, the re-apply test)
-- runs 0067 again, but no longer 0079 and 0081, which took its objects away:
-- they name the column 0155 renamed and are skipped from then on. What 0067
-- re-created under the old word goes here again, the way 0079 and 0081 removed
-- it. On an instance none of it exists and nothing happens.
DO $$
DECLARE
  target   record;
  fn       oid;
  here     text := quote_ident(current_schema()) || '.';
  agents   regclass := to_regclass(here || 'agents');
  settings regclass := to_regclass(here || 'multi_orchestrator_settings');
BEGIN
  FOR target IN
    SELECT * FROM (VALUES (agents, 'agents_kind_immutable'), (settings, 'fallback_agent_not_facilitator')) AS t(tbl, trigger_name)
  LOOP
    CONTINUE WHEN target.tbl IS NULL;
    SELECT tgfoid INTO fn FROM pg_trigger
     WHERE tgrelid = target.tbl AND tgname = target.trigger_name AND NOT tgisinternal;
    IF FOUND THEN
      EXECUTE format('DROP TRIGGER %I ON %s', target.trigger_name, target.tbl);
      IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgfoid = fn) THEN
        EXECUTE format('DROP FUNCTION %s', fn::regprocedure);
      END IF;
    END IF;
  END LOOP;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS agents_kind_check', agents);
  EXECUTE format('ALTER TABLE %s DROP COLUMN IF EXISTS kind', agents);
END
$$;
