-- ADR 0463 — a named set of people is a `group` in code, and its people are
-- `members`. Until now the code said `role` and `holder` (ADR 0110, ADR 0130),
-- while the product and ADR 0424 said "group". This file renames what the
-- Conductor series created and rewrites what it stored. The cut is hard: the
-- kernel that ships with this file reads only the new names.
--
--   conductor_roles                      -> conductor_groups
--   conductor_role_assignments           -> conductor_group_members
--     .role_key                          -> .group_key
--     .holder_id                         -> .member_id
--   conductor_ephemeral_attachments.role_key -> .group_key
--   conductor_notify_role_changed()      -> conductor_notify_group_changed()
--   trigger conductor_role_changed_trg   -> conductor_group_changed_trg
--   NOTIFY channel conductor_role_changed -> conductor_group_changed
--   conductor_awaits.principal_kind 'role' -> 'group' (value and CHECK)
--   conductor_runs / conductor_run_steps .error_code 'no_role_holder' -> 'no_group_member'
--   graphs of conductor_workflow_versions / conductor_workflow_drafts:
--     steps[].human.principal.kind "role" -> "group"
--   manifests of conductor_template_versions: the same in manifest.graph,
--     placeholders "slot:role:<key>" -> "slot:group:<key>", slots.roles -> slots.groups
--
-- NOT rewritten, on purpose:
--   * conductor_ephemeral_run_state.state — a plugin's working memory for one
--     run; the kernel does not own its shape.
--   * error_message texts and the `actor` blob of run steps — a record of what
--     happened, in the words of the time.
--   * admin_audit rows (`conductor.role_*`, `conductor-role:<key>`) — the audit
--     trail is not rewritten (ADR 0463); new rows use the new names.
--
-- RESERVED SLUG: `/conductors/groups` is a reserved route segment from now on,
-- and a workflow with the slug `groups` would be shadowed by it. No version of
-- the kernel can change a slug, so refusing here would leave an upgrade that
-- only hand-written SQL could unblock. This file renames instead:
--   * a workflow that was removed (`reaped_at` set) is left alone: nothing
--     routes to it, and its slug cannot be taken again either way;
--   * a live workflow gets the first free of `groups-workflow`,
--     `groups-workflow-2`, `groups-workflow-3`, …; workflow triggers of other
--     workflows that name it (`triggers[].sourceWorkflows`, published versions
--     and drafts) follow, so the chain keeps running;
--   * each rename raises `NOTICE conductor.reserved_slug_renamed: …`, which the
--     migrator writes to the boot log (docs/upgrading.md says where to look).
-- Not rewritten: `conductor_template_instantiations.workflow_slug`, a record of
-- the slug a workflow was created under.
--
-- Rollback: none. An older kernel cannot read these names (ADR 0463, residual
-- risk; docs/upgrading.md).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; value rewrites match only old values; the CHECK is dropped and
-- added again. The schema CI applies every file twice.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names a renamed column cannot be re-applied after this one):
-- renames-column: conductor_role_assignments.role_key group_key
-- renames-column: conductor_role_assignments.holder_id member_id
-- renames-column: conductor_ephemeral_attachments.role_key group_key

-- A helper for the life of this file: one graph in, the same graph out with
-- `old_slug` replaced by `new_slug` in every `triggers[].sourceWorkflows`.
-- Trigger order and the order inside each list are kept.
CREATE OR REPLACE FUNCTION conductor_0023_source_slug(graph JSONB, old_slug TEXT, new_slug TEXT) RETURNS JSONB AS $$
  SELECT CASE
    WHEN jsonb_typeof(graph -> 'triggers') IS DISTINCT FROM 'array' THEN graph
    ELSE jsonb_set(graph, '{triggers}', COALESCE((
      SELECT jsonb_agg(
               CASE
                 WHEN jsonb_typeof(tr -> 'sourceWorkflows') = 'array' AND (tr -> 'sourceWorkflows') ? old_slug
                 THEN jsonb_set(tr, '{sourceWorkflows}', (
                        SELECT jsonb_agg(CASE WHEN src = to_jsonb(old_slug) THEN to_jsonb(new_slug) ELSE src END ORDER BY src_ord)
                          FROM jsonb_array_elements(tr -> 'sourceWorkflows') WITH ORDINALITY AS s(src, src_ord)))
                 ELSE tr
               END
               ORDER BY ord)
        FROM jsonb_array_elements(graph -> 'triggers') WITH ORDINALITY AS e(tr, ord)
    ), '[]'::jsonb))
  END
$$ LANGUAGE sql IMMUTABLE;

DO $$
DECLARE
  wf RECORD;
  candidate TEXT;
  n INTEGER;
BEGIN
  FOR wf IN
    SELECT id, slug FROM conductor_workflows
     WHERE lower(slug) = 'groups' AND reaped_at IS NULL
     ORDER BY created_at, id
  LOOP
    candidate := 'groups-workflow';
    n := 1;
    WHILE EXISTS (SELECT 1 FROM conductor_workflows WHERE lower(slug) = candidate) LOOP
      n := n + 1;
      candidate := 'groups-workflow-' || n;
    END LOOP;

    UPDATE conductor_workflows SET slug = candidate, updated_at = now() WHERE id = wf.id;
    UPDATE conductor_workflow_versions
       SET graph = conductor_0023_source_slug(graph, wf.slug, candidate)
     WHERE graph IS DISTINCT FROM conductor_0023_source_slug(graph, wf.slug, candidate);
    UPDATE conductor_workflow_drafts
       SET graph = conductor_0023_source_slug(graph, wf.slug, candidate)
     WHERE graph IS DISTINCT FROM conductor_0023_source_slug(graph, wf.slug, candidate);

    RAISE NOTICE 'conductor.reserved_slug_renamed: workflow % had the slug "%", which is a reserved route segment from this version on (ADR 0463). Its slug is now "%": its page, its run and webhook addresses and workflow triggers that name it use the new slug.', wf.id, wf.slug, candidate;
  END LOOP;
END
$$;

DROP FUNCTION conductor_0023_source_slug(JSONB, TEXT, TEXT);

-- Tables, columns, index and constraint names.
DO $$
BEGIN
  IF to_regclass('conductor_roles') IS NOT NULL AND to_regclass('conductor_groups') IS NULL THEN
    ALTER TABLE conductor_roles RENAME TO conductor_groups;
  END IF;
  IF to_regclass('conductor_role_assignments') IS NOT NULL AND to_regclass('conductor_group_members') IS NULL THEN
    ALTER TABLE conductor_role_assignments RENAME TO conductor_group_members;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('conductor_group_members')
              AND attname = 'role_key' AND NOT attisdropped) THEN
    ALTER TABLE conductor_group_members RENAME COLUMN role_key TO group_key;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('conductor_group_members')
              AND attname = 'holder_id' AND NOT attisdropped) THEN
    ALTER TABLE conductor_group_members RENAME COLUMN holder_id TO member_id;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('conductor_ephemeral_attachments')
              AND attname = 'role_key' AND NOT attisdropped) THEN
    ALTER TABLE conductor_ephemeral_attachments RENAME COLUMN role_key TO group_key;
  END IF;

  IF to_regclass('conductor_role_assignments_role_idx') IS NOT NULL
     AND to_regclass('conductor_group_members_group_idx') IS NULL THEN
    ALTER INDEX conductor_role_assignments_role_idx RENAME TO conductor_group_members_group_idx;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conductor_roles_pkey'
              AND conrelid = to_regclass('conductor_groups')) THEN
    ALTER TABLE conductor_groups RENAME CONSTRAINT conductor_roles_pkey TO conductor_groups_pkey;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conductor_role_assignments_pkey'
              AND conrelid = to_regclass('conductor_group_members')) THEN
    ALTER TABLE conductor_group_members
      RENAME CONSTRAINT conductor_role_assignments_pkey TO conductor_group_members_pkey;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'conductor_role_assignments_role_key_fkey'
              AND conrelid = to_regclass('conductor_group_members')) THEN
    ALTER TABLE conductor_group_members
      RENAME CONSTRAINT conductor_role_assignments_role_key_fkey TO conductor_group_members_group_key_fkey;
  END IF;
END
$$;

-- The change notification follows the table.
CREATE OR REPLACE FUNCTION conductor_notify_group_changed() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('conductor_group_changed', COALESCE(NEW.group_key, OLD.group_key));
  RETURN NULL;
END; $$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS conductor_role_changed_trg ON conductor_group_members;
DROP TRIGGER IF EXISTS conductor_group_changed_trg ON conductor_group_members;
CREATE TRIGGER conductor_group_changed_trg
  AFTER INSERT OR UPDATE OR DELETE ON conductor_group_members
  FOR EACH ROW EXECUTE FUNCTION conductor_notify_group_changed();
DROP FUNCTION IF EXISTS conductor_notify_role_changed();

-- Awaits: the stored kind and its CHECK.
ALTER TABLE conductor_awaits DROP CONSTRAINT IF EXISTS conductor_awaits_principal_kind_check;
UPDATE conductor_awaits SET principal_kind = 'group' WHERE principal_kind = 'role';
ALTER TABLE conductor_awaits ADD CONSTRAINT conductor_awaits_principal_kind_check
  CHECK (principal_kind IN ('user', 'group', 'timer'));

-- Run error codes (no CHECK by design, 0013): the read path drops a code it
-- does not know, so the stored value follows the union.
UPDATE conductor_runs SET error_code = 'no_group_member' WHERE error_code = 'no_role_holder';
UPDATE conductor_run_steps SET error_code = 'no_group_member' WHERE error_code = 'no_role_holder';

-- Stored graphs. A helper for the life of this file: one graph in, the same
-- graph out with every human principal of kind "role" as kind "group" and
-- every "slot:role:<key>" placeholder as "slot:group:<key>". Step order kept.
CREATE OR REPLACE FUNCTION conductor_0023_group_graph(graph JSONB) RETURNS JSONB AS $$
  SELECT CASE
    WHEN jsonb_typeof(graph -> 'steps') IS DISTINCT FROM 'array' THEN graph
    ELSE jsonb_set(graph, '{steps}', COALESCE((
      SELECT jsonb_agg(
               CASE
                 WHEN jsonb_typeof(step #> '{human,principal}') IS DISTINCT FROM 'object' THEN step
                 ELSE jsonb_set(step, '{human,principal}',
                        (step #> '{human,principal}')
                        || CASE WHEN step #>> '{human,principal,kind}' = 'role'
                                THEN '{"kind":"group"}'::jsonb ELSE '{}'::jsonb END
                        || CASE WHEN left(step #>> '{human,principal,ref}', 10) = 'slot:role:'
                                THEN jsonb_build_object('ref', 'slot:group:' || substr(step #>> '{human,principal,ref}', 11))
                                ELSE '{}'::jsonb END)
               END
               ORDER BY ord)
        FROM jsonb_array_elements(graph -> 'steps') WITH ORDINALITY AS e(step, ord)
    ), '[]'::jsonb))
  END
$$ LANGUAGE sql IMMUTABLE;

UPDATE conductor_workflow_versions
   SET graph = conductor_0023_group_graph(graph)
 WHERE graph IS DISTINCT FROM conductor_0023_group_graph(graph);

UPDATE conductor_workflow_drafts
   SET graph = conductor_0023_group_graph(graph)
 WHERE graph IS DISTINCT FROM conductor_0023_group_graph(graph);

-- Template manifests: the graph, and the slot declarations `slots.roles`.
-- A manifest that (against every writer) carries both `roles` and `groups`
-- keeps its `groups` and loses the retired key.
UPDATE conductor_template_versions
   SET manifest = jsonb_set(manifest, '{graph}', conductor_0023_group_graph(manifest -> 'graph'))
 WHERE jsonb_typeof(manifest -> 'graph') = 'object'
   AND manifest -> 'graph' IS DISTINCT FROM conductor_0023_group_graph(manifest -> 'graph');

UPDATE conductor_template_versions
   SET manifest = jsonb_set(
         manifest, '{slots}',
         ((manifest -> 'slots') - 'roles')
         || jsonb_build_object('groups', COALESCE(manifest #> '{slots,groups}', manifest #> '{slots,roles}')))
 WHERE jsonb_typeof(manifest -> 'slots') = 'object'
   AND (manifest -> 'slots') ? 'roles';

DROP FUNCTION conductor_0023_group_graph(JSONB);
