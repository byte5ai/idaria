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
- **Docs:** `compat.core` examples say `">=2.0 <3.0"` and state the rule.
- `KERNEL_SQL_RELATIONS` keeps `agent_persona_skills` and `agent_subagents` (migrations 0006
  and 0003 still create them).
