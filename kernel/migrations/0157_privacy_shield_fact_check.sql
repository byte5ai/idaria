-- ── Glossary rename: Privacy Shield plugin and fact check plugin, stored values ──
--
-- The two safety plugins got new ids (hard cut, owner decision of 2026-12-11):
--
--   @idaria/plugin-privacy-guard  -> @idaria/plugin-privacy-shield
--   @idaria/verifier              -> @idaria/fact-check
--
-- The kernel stores a plugin's id in its bindings and grants. The grant tables
-- are deny-by-default, and built-ins are seeded by id: a row left under the
-- former id is a binding or a permission the plugin silently loses, i.e. an
-- agent without its shield or without its fact check. This file moves the id
-- in every core table that holds one for these two plugins, and the stored
-- values that carried a former name:
--
--   <table>.plugin_id / producer / owner_ref / caller_agent / asked_by
--                                   former id            -> new id
--   agent_plugins.config            "_privacy_mode": "guarded" -> "shielded"
--                                   (every plugin; the kernel's per-plugin mode)
--   agent_plugins.config            verifier_<x>         -> fact_check_<x>
--                                   (rows of the fact check plugin only)
--
-- The files outside Postgres (`installed.json`, the uninstall marks, the vault
-- scope) are moved by the kernel before plugins start
-- (`src/plugins/safetyPluginRename.ts`). The tables the fact check writes are
-- renamed in the knowledge-graph series (`0043_fact_check_tables.sql`).
--
-- Not rewritten, on purpose: `turn_receipts` (hash-chained; the receipt key
-- `verifierEgress` keeps its name and the reader keeps reading it),
-- `admin_audit` and `discretion_flow_audit` (audit history), profile snapshots
-- (signed). New rows use the new names.
--
-- Not reversible by an image rollback: a kernel older than this file looks its
-- two safety plugins up under the former ids and finds neither binding nor
-- grant (accepted residual risk, see docs/upgrading.md).
--
-- Idempotent: every update matches only rows that still carry a former id,
-- value or key. A table or column this database does not have is skipped.

DO $$
DECLARE
  pair record;
  loc  record;
BEGIN
  FOR pair IN
    SELECT * FROM (VALUES
      ('@idaria/plugin-privacy-guard', '@idaria/plugin-privacy-shield'),
      ('@idaria/verifier',             '@idaria/fact-check')
    ) AS p(former, successor)
  LOOP
    FOR loc IN
      SELECT * FROM (VALUES
        ('agent_plugins',                    'plugin_id'),
        ('plugin_sql_grants',                'plugin_id'),
        ('plugin_mcp_grants',                'plugin_id'),
        ('plugin_public_path_grants',        'plugin_id'),
        ('plugin_kernel_capability_grants',  'plugin_id'),
        ('plugin_access_scope_grants',       'plugin_id'),
        ('plugin_person_data_declarations',  'plugin_id'),
        ('plugin_kept_object_key_prefixes',  'plugin_id'),
        ('plugin_verdicts',                  'plugin_id'),
        ('dev_repo_plugin_grants',           'plugin_id'),
        ('execution_scopes',                 'plugin_id'),
        ('generated_objects',                'producer'),
        ('credentials',                      'owner_ref'),
        ('credential_asks',                  'owner_ref'),
        ('mcp_call_log',                     'caller_agent'),
        ('execution_grant_uses',             'asked_by')
      ) AS l(tbl, col)
    LOOP
      -- Pinned to the schema this file runs in (see 0153).
      CONTINUE WHEN NOT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema() AND table_name = loc.tbl AND column_name = loc.col
      );
      BEGIN
        EXECUTE format('UPDATE %I.%I SET %I = $2 WHERE %I = $1', current_schema(), loc.tbl, loc.col, loc.col)
          USING pair.former, pair.successor;
      EXCEPTION WHEN unique_violation THEN
        -- A row under the new id already holds this key: it is the current
        -- one. The former row stays where it is and is no longer read.
        RAISE NOTICE '0157: % rows of %.% already exist under %, former rows left in place',
          pair.former, loc.tbl, loc.col, pair.successor;
      END;
    END LOOP;
  END LOOP;
END $$;

-- The kernel's per-plugin privacy mode: the default value was renamed.
UPDATE agent_plugins
   SET config = jsonb_set(config, '{_privacy_mode}', '"shielded"'::jsonb)
 WHERE config ->> '_privacy_mode' = 'guarded';

-- The fact check's setup keys. A value already stored under the new key wins.
UPDATE agent_plugins ap
   SET config = COALESCE((
         SELECT jsonb_object_agg(
                  CASE WHEN e.key LIKE 'verifier\_%' THEN 'fact_check_' || substr(e.key, length('verifier_') + 1) ELSE e.key END,
                  e.value)
           FROM jsonb_each(ap.config) AS e(key, value)
          WHERE NOT (e.key LIKE 'verifier\_%' AND ap.config ? ('fact_check_' || substr(e.key, length('verifier_') + 1)))
       ), '{}'::jsonb)
 WHERE ap.plugin_id = '@idaria/fact-check'
   AND EXISTS (SELECT 1 FROM jsonb_object_keys(ap.config) AS k(key) WHERE k.key LIKE 'verifier\_%');

-- rollback (manual, with the older image): swap the ids back in the tables
-- above; UPDATE agent_plugins SET config = jsonb_set(config, '{_privacy_mode}', '"guarded"') WHERE config ->> '_privacy_mode' = 'shielded';
