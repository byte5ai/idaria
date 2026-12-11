### Glossary code names: the four renames are merged, with the review fixes

The four rename units (ADR 0459 to 0463) are merged into one branch. On top of them:

- **A manifest that still uses a retired name is refused by name at every door**
  (`src/plugins/retiredManifestNames.ts`). Until now the named message only reached the kernel
  log and an upload answered `422 package.manifest_invalid`. Now `permissions.subAgents`,
  `archetype.omits` / `omission_reasons` with `persona_skill` or `sub_agent`, and
  `agent_templates[].persona` answer `422 package.retired_permission` /
  `package.retired_manifest_name` at upload and `422 install.retired_permission` /
  `install.retired_manifest_name` at install, with field, old name and new name. An installed
  plugin with such a manifest is recorded at boot as `errored` with the new activation code
  `manifest_name_retired`; uploading a corrected version lifts that and starts it.
- **A stored `sub_agent_model`** leaves the kernel running and the agent runtime
  (`@idaria/orchestrator`) blocked at once with the new activation code `config_key_retired`
  and a message naming `helper_model`; the next start tries again, so removing the key is
  enough.
- **Migrations 0154 (core) and Conductor 0023 no longer stop on a workflow with the slug
  `groups`.** A removed workflow is ignored; a live one is renamed to `groups-workflow` (with
  a number if that is taken), workflow triggers that name it follow, and the boot log carries
  `conductor.reserved_slug_renamed` (the Conductor migrator now logs notices a migration
  raises by code).
- **Docs:** `compat.core` examples say `">=2.0 <3.0"` and state the rule.
- `KERNEL_SQL_RELATIONS` keeps `agent_persona_skills` and `agent_subagents` (migrations 0006
  and 0003 still create them).
- The guard for the former kind name also finds the two words wrapped over a comment line
  break; five such comments say "system function" now. ADR 0458 and its changelog entry name
  `system-function` as the kind to update to.
- ADR 0460 names the types as they are in the code (`AgentRuntimeConfig.workingModes`,
  `HydrateDeps`). Comments and test names that said "personality" for a working mode are
  corrected, and the persona guard exempts only the `.sql` files of a migration series.
- `docs/upgrading.md` says that an `.env` copied from `.env.example` carries three of the
  renamed `SUB_AGENT_*` variables. Two comments in `coreCompat.ts` no longer present the 1.x
  range of old packages as 2.x.
- Migration 0154 lets an access-scope binding stored at the 320-character limit keep its
  place after `role:` became `group:` (the column check allows 321; the kernel still writes
  at most 320).
- Six comments that meant an operator role or a database role say "role" again, and the
  group guard also catches a negated comparison (`kind !== 'role'`).
