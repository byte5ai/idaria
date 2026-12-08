### Added — an operator deletes what an uninstalled plugin left; uninstall keeps it (#2574, ADR 0425) (2026-12-08)

An uninstall keeps a plugin's data, as it always did; deleting it is now a separate, previewed
and audited operator action. Three routes on `/api/v1/admin/runtime` (session required):
`GET /plugin-data` lists uninstalled plugin ids with leftover data and `plg_` names no known id
accounts for; `GET /plugin-data/:id[?include=a,b]` returns the inventory of any id and, for a
plugin that is not installed, a `previewToken` (HMAC with a sub-key of the session signing key,
10 minutes, bound to the inventory and the selection); `DELETE /plugin-data/:id` with
`{ confirm: "<id>", previewToken, include? }` deletes. Refusals: `plugin_data.installed`,
`plugin_data.sql_granted`, `plugin_data.confirm_mismatch`, `plugin_data.preview_invalid`,
`plugin_data.inventory_changed`, `plugin_data.include_invalid`, and 503
`plugin_data.audit_unavailable` without a database.

What belongs to a plugin is decided by evidence (`platform/pluginDataInventory.ts`): the ledger
its manifest names and the relations its migration files create (`pluginDataMigrationScan.ts`),
its archetype schema and roles, and the rows of its kernel tables
(`PLUGIN_OWNED_KERNEL_RELATIONS`, the tables stay). A name another catalog plugin also creates is
`contested` and kept; a `plg_<plugin>_` relation without evidence is `unattributed` and kept
unless the operator includes it by name. Kernel relations are never dropped. The SQL part runs in
one transaction under a new per-plugin namespace lock (`PLUGIN_NAMESPACE_LOCK_NS` 4421, which
`runPluginMigrations` now takes before its unchanged ledger lock), with the new audit action
`plugin.data_purge` written inside it; memory trees (plugin-wide, per-agent, claimed top-level
trees and their claim records) and the object files of `teams_attachments` go after the commit,
best effort, with a second audit row.

A first SQL grant (`PUT /installed/:id/grants` with `sql: true`, no grant on record) over leftover
SQL data answers 409 `runtime.sql_existing_data` with names and counts unless the body sets
`adopt_existing_data: true`; the adoption is recorded in `plugin.grants_change`
(`after.sql.adopted_existing_data`). The install job's `activation_state.missing` marks such a
grant with `existing_data: true`. `lifecycle.uninstall_policy` is deprecated: still accepted,
never evaluated, one notice per plugin; it is removed from the boilerplate and the two reference
plugins. No migration, no new environment variable, no plugin-api change.
