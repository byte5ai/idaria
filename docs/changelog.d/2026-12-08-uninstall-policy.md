### Added — an operator deletes what an uninstalled plugin left; uninstall keeps it (#2574, ADR 0425) (2026-12-08)

An uninstall keeps a plugin's data, as it always did; deleting it is now a separate, previewed
and audited operator action. Three routes on `/api/v1/admin/runtime` (session required):
`GET /plugin-data` lists uninstalled plugin ids with leftover data (estimated counts only) and
`plg_` names no known id accounts for; `GET /plugin-data/:id[?include=a,b]` returns the
inventory of any id and, for a plugin that is not installed, a `previewToken` (HMAC with a
sub-key of the session signing key, 10 minutes, bound to the inventory and the selection);
`DELETE /plugin-data/:id` with `{ confirm: "<id>", previewToken, include? }` deletes. The stable
error codes are listed in ADR 0425 D2.

What belongs to a plugin is decided by evidence (`platform/pluginDataInventory.ts`): the ledger
its manifest names, the relations created by the migration files its own ledger records as
applied (`pluginDataMigrationScan.ts`, which masks comments, literals and `$$` bodies and treats
anything it cannot read with confidence as no evidence), its archetype schema and roles, and the
rows of its kernel tables (`PLUGIN_OWNED_KERNEL_RELATIONS`, emptied with one `TRUNCATE`, the
tables stay). Names outside the plugin's `plg_` prefix and `plg_` relations without evidence are
kept unless the operator includes them by name; names another plugin may own are `contested`
and never deleted. Kernel relations are never dropped. The SQL part runs in one transaction
under the plugin's namespace lock (`PLUGIN_NAMESPACE_LOCK_NS` 4421, keyed on the archetype schema
name, which `runPluginMigrations` now takes before its unchanged ledger lock), refuses when an
object outside the archetype schema depends on it, and writes the new audit action
`plugin.data_purge` inside the transaction. Memory trees and Teams attachment files (only under
`TEAMS_ATTACHMENT_KEY_PREFIX`, none a kernel row still references) go after the commit, best
effort, with a second audit row naming every key left in place.

A SQL grant with no grant on record (`PUT /installed/:id/grants` with `sql: true`) over leftover
SQL data answers 409 `runtime.sql_existing_data` with names and counts unless the body sets
`adopt_existing_data: true`; the adoption is recorded in `plugin.grants_change`
(`after.sql.adopted_existing_data`). The install job's `activation_state.missing` marks such a
grant with `existing_data: true`. `lifecycle.uninstall_policy` is deprecated: still accepted,
never evaluated, one notice per plugin; it is removed from the boilerplate and the two reference
plugins. No migration, no new environment variable, no plugin-api change.
