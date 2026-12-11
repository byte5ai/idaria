-- ── ADR 0463 — a named set of people is a `group` in code ─────────────────
--
-- The principal of a group was `role:<key>` and its kind `role` (ADR 0110),
-- while the product and ADR 0424 call it a group. This file renames what the
-- core series created and rewrites what it stored. The Conductor's own tables
-- (`conductor_roles`, awaits, graphs, template manifests) are renamed in the
-- Conductor series, file 0023_groups.sql. The cut is hard: the kernel that
-- ships with this file reads only the new names.
--
--   audience_role_grants                 -> audience_group_grants   (.role_key -> .group_key)
--   audience_role_denials                -> audience_group_denials  (.role_key -> .group_key)
--   audience_direct_grants / _denials    .principal_kind 'role' -> 'group'
--   agent_availability_principals        .principal 'role:<key>' -> 'group:<key>', CHECK
--   plugin_access_scope_grants           .principal 'role:<key>' -> 'group:<key>', CHECK
--   credentials.owner_kind, credential_grants.principal_kind,
--   credential_asks.requester_kind / .owner_kind      'role' -> 'group'
--   dev_job_gates.principal_kind         'role' -> 'group', CHECK
--   dev_repos.approver_role_key          -> approver_group_key
--
-- A `group:<key>` row cannot exist before this file ran (both CHECKs refused
-- it), so the rewrite of a principal cannot collide with a stored one.
--
-- Not rewritten: `admin_audit` rows. The audit trail keeps the words of its
-- time (ADR 0463); new rows use the new names.
--
-- REFUSAL: `/conductors/groups` is a reserved route segment from now on. The
-- Conductor series refuses a workflow with the slug `groups`; this file checks
-- the same first, so neither series renames anything on such a database.
--
-- Rollback: none. An older kernel cannot read these names (ADR 0463, residual
-- risk; docs/upgrading.md).
--
-- Idempotent: every rename runs only while the old name exists and the new one
-- does not; value rewrites match only old values; CHECKs are dropped and added
-- again. A table a deployment never created is skipped. The schema CI applies
-- every file twice.
--
-- Machine-readable for scripts/migration-reapply-skips.mjs (an earlier file
-- that names a renamed column cannot be re-applied after this one):
-- renames-column: audience_role_grants.role_key group_key
-- renames-column: audience_role_denials.role_key group_key
-- renames-column: dev_repos.approver_role_key approver_group_key

DO $$
DECLARE
  taken TEXT;
BEGIN
  IF to_regclass('conductor_workflows') IS NOT NULL THEN
    EXECUTE $q$SELECT id::text FROM conductor_workflows WHERE lower(slug) = 'groups' LIMIT 1$q$ INTO taken;
    IF taken IS NOT NULL THEN
      RAISE EXCEPTION 'conductor.reserved_slug_in_use: workflow % has the slug "groups", which is a reserved route segment from this version on (ADR 0463). Give the workflow another slug on the previous version, then update again.', taken;
    END IF;
  END IF;
END
$$;

-- Audience grants and denials of a group.
DO $$
BEGIN
  IF to_regclass('audience_role_grants') IS NOT NULL AND to_regclass('audience_group_grants') IS NULL THEN
    ALTER TABLE audience_role_grants RENAME TO audience_group_grants;
  END IF;
  IF to_regclass('audience_role_denials') IS NOT NULL AND to_regclass('audience_group_denials') IS NULL THEN
    ALTER TABLE audience_role_denials RENAME TO audience_group_denials;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('audience_group_grants')
              AND attname = 'role_key' AND NOT attisdropped) THEN
    ALTER TABLE audience_group_grants RENAME COLUMN role_key TO group_key;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('audience_group_denials')
              AND attname = 'role_key' AND NOT attisdropped) THEN
    ALTER TABLE audience_group_denials RENAME COLUMN role_key TO group_key;
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audience_role_grants_pkey'
              AND conrelid = to_regclass('audience_group_grants')) THEN
    ALTER TABLE audience_group_grants RENAME CONSTRAINT audience_role_grants_pkey TO audience_group_grants_pkey;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'audience_role_denials_pkey'
              AND conrelid = to_regclass('audience_group_denials')) THEN
    ALTER TABLE audience_group_denials RENAME CONSTRAINT audience_role_denials_pkey TO audience_group_denials_pkey;
  END IF;

  -- Direct rows name a person today; a `role` kind there would be a row no
  -- reader finds after the cut.
  IF to_regclass('audience_direct_grants') IS NOT NULL THEN
    UPDATE audience_direct_grants SET principal_kind = 'group' WHERE principal_kind = 'role';
  END IF;
  IF to_regclass('audience_direct_denials') IS NOT NULL THEN
    UPDATE audience_direct_denials SET principal_kind = 'group' WHERE principal_kind = 'role';
  END IF;
END
$$;

-- Agent availability and access-scope bindings: the stored principal string.
DO $$
BEGIN
  IF to_regclass('agent_availability_principals') IS NOT NULL THEN
    ALTER TABLE agent_availability_principals
      DROP CONSTRAINT IF EXISTS agent_availability_principals_principal_check;
    UPDATE agent_availability_principals
       SET principal = 'group:' || substr(principal, 6)
     WHERE left(principal, 5) = 'role:';
    ALTER TABLE agent_availability_principals
      ADD CONSTRAINT agent_availability_principals_principal_check
      CHECK (principal ~ '^(user|group):.+');
  END IF;

  IF to_regclass('plugin_access_scope_grants') IS NOT NULL THEN
    ALTER TABLE plugin_access_scope_grants
      DROP CONSTRAINT IF EXISTS plugin_access_scope_grants_principal_check;
    UPDATE plugin_access_scope_grants
       SET principal = 'group:' || substr(principal, 6)
     WHERE left(principal, 5) = 'role:';
    ALTER TABLE plugin_access_scope_grants
      ADD CONSTRAINT plugin_access_scope_grants_principal_check
      CHECK (principal ~ '^(user|group):\S(.*\S)?$' AND length(principal) <= 320);
  END IF;
END
$$;

-- Credentials: owner, grantee and the two sides of an ask (no CHECK on the kind).
DO $$
BEGIN
  IF to_regclass('credentials') IS NOT NULL THEN
    UPDATE credentials SET owner_kind = 'group' WHERE owner_kind = 'role';
  END IF;
  IF to_regclass('credential_grants') IS NOT NULL THEN
    UPDATE credential_grants SET principal_kind = 'group' WHERE principal_kind = 'role';
  END IF;
  IF to_regclass('credential_asks') IS NOT NULL THEN
    UPDATE credential_asks SET requester_kind = 'group' WHERE requester_kind = 'role';
    UPDATE credential_asks SET owner_kind = 'group' WHERE owner_kind = 'role';
  END IF;
END
$$;

-- Dev platform (0023): the gate's principal kind and the approver group of a repo.
DO $$
BEGIN
  IF to_regclass('dev_job_gates') IS NOT NULL THEN
    ALTER TABLE dev_job_gates DROP CONSTRAINT IF EXISTS dev_job_gates_principal_kind_check;
    UPDATE dev_job_gates SET principal_kind = 'group' WHERE principal_kind = 'role';
    ALTER TABLE dev_job_gates ADD CONSTRAINT dev_job_gates_principal_kind_check
      CHECK (principal_kind IN ('user', 'group'));
  END IF;

  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('dev_repos')
              AND attname = 'approver_role_key' AND NOT attisdropped)
     AND NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('dev_repos')
              AND attname = 'approver_group_key' AND NOT attisdropped) THEN
    ALTER TABLE dev_repos RENAME COLUMN approver_role_key TO approver_group_key;
  END IF;
END
$$;
