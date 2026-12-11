# Plugin platform — rules (plugin data after uninstall)

<!-- Part 8 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `middleware/src/platform/pluginDataInventory.ts`, `…/pluginDataAttribution.ts`,
`…/pluginDataMigrationScan.ts`, `…/pluginDataCatalogReads.ts`, `…/pluginDataPurge.ts`,
`…/pluginDataStatements.ts`, `…/pluginDataObjects.ts`, `…/pluginDataMemory.ts`, `…/pluginKeptData.ts`,
`…/pluginDataPreviewToken.ts`, `middleware/src/routes/pluginData.ts`,
`middleware/src/routes/runtimeGrantsExistingData.ts`, `middleware/src/routes/install.ts`
**Decisions:** [ADR-0425](../adr/0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md) plugin data outlives the
uninstall

## What belongs to a plugin

<a id="plg-98"></a>**PLG-98** — Uninstalling keeps a plugin's data; deleting it is a separate, previewed,
audited administrator action. Attribution is by evidence, never by name prefix alone: a relation belongs to
plugin X only if (a) it is X's manifest ledger; (b) a migration file of X's package that X's own ledger
records as applied creates it (`CREATE TABLE | VIEW | MATERIALIZED VIEW | SEQUENCE`; ledger read inside
the purge transaction; for a plugin with its own database only `public.<name>`); (c) it is X's blueprint
schema or role; (d) it is in `PLUGIN_OWNED_KERNEL_RELATIONS[X]` (rows only); or (e) X's stored person-data
declaration names it ([PLG-108](plugin-platform-purge.md#plg-108)). Kernel relations are never
attributed or includable. Migration scanning masks comments, string literals and dollar-quoted bodies,
ignores `TEMP`, needs identifier boundaries; a file that fails, mentions `search_path`, is JavaScript or
exceeds 1,000,000 bytes contributes nothing and warns (`migration_unparsed`, `migration_not_sql`,
`migration_too_large`, `migrations_unreadable`); parses are cached by path, size and mtime.
*Source: ADR 0425 D1.*

<a id="plg-99"></a>**PLG-99** — Contested (listed, kept, never includable): X has evidence and another
catalog plugin also claims it under (a) or (b); a `plg_` name outside X's prefix; a name under an
installed known id's prefix; a name outside every prefix while an installed plugin has unreadable
migrations. A name only another plugin claims is not in X's inventory. `named_outside_prefix` (X's
evidence names a non-`plg_` table, for example `teams_question_cards`) and unattributed (under
`plg_<folded X>_` without evidence, or with X's evidence but also under a longer or equally folded prefix
of another known, uninstalled id) are kept by default and includable one by one by name. A `plg_`
namespace with no known id is purged by naming an id that folds to it; only included relations go.
Known deviation: see [#2815](https://github.com/byte5ai/idaria/issues/2815). Without the package: `package_missing`. Runtime-created tables are found only through a declaration.
Known ids: catalog, installed registry, `plugin_sql_grants`, built-in opt-outs, owned-kernel-table keys,
stored declarations; if any source is unreadable the inventory is `known_ids_incomplete` and a purge is
refused (`503 plugin_data.known_ids_incomplete`). A blueprint schema shared by another id that folds to
the same names is not dropped.
*Source: ADR 0425 D1; ADR 0426 D2.*

<a id="plg-100"></a>**PLG-100** — Deletion: attributed tables, views and sequences are dropped without
`CASCADE` (ledger included); the blueprint schema with `DROP SCHEMA … CASCADE`, then `DROP OWNED BY` and
`DROP ROLE` for `idaria_plg_<folded>_rt` and `_mig` (without `CREATEROLE` nothing is deleted, `503
plugin_data.database_rights_missing`); before that `pg_depend` is read, and an outside object depending
on the schema, an object the roles own outside it, or a role holding objects or rights in another
database refuses the purge (`dependent_objects`). Plugin-owned kernel tables are emptied with one
`TRUNCATE a, b, …` without `CASCADE` (an outside table referencing one refuses); the tables stay.
Blueprint plugins are flagged: their agents stay disabled and their process data goes. Row counts are
exact under a 2,000 ms timeout, else estimated from `reltuples` and marked "≈"; listings, the install
hint and the grant check use estimates and skip the memory scan.
*Source: ADR 0425 D1.*

<a id="plg-101"></a>**PLG-101** — Memory trees `/memories/agents/<id>` (and the legacy prefix),
`/memories/orchestrators/<every slug>/plugins/<id>` and claimed top-level trees (with their claim records)
are deleted recursively after the SQL commit, kept if the plugin was installed meanwhile; an invalid claim
name is skipped (`memory_tree_invalid`). Object files behind plugin-owned rows (`teams_attachments.storage_key`)
are collected in the transaction and deleted after the commit (memory first, then objects), best effort,
only keys under the Teams attachment prefix or a prefix recorded at uninstall, never a key a kernel row
still references (`datasets.source_storage_key`, `generated_objects.storage_key`,
`attachment_scope_bindings.storage_key`); keys left in place are named only in the second audit entry
(`after.objects.keys_left`), logs carry counts. Known deviation: see [#2809](https://github.com/byte5ai/idaria/issues/2809). Not covered:
knowledge-graph entities and facts, secrets (uninstall deletes them), persons (user purge).
*Source: ADR 0425 D1; ADR 0446.*

## Routes and procedure

<a id="plg-102"></a>**PLG-102** — Three session routes on `/api/v1/admin/runtime`: `GET /plugin-data` lists
uninstalled known ids with leftovers (own-prefix relations, ledger, blueprint schema or roles, owned
rows, memory trees, unattributed relations, stored declarations) and unaccounted `plg_` names, each with an
estimate summary (`estimated_rows`, `rows_estimated: true`, `has_archetype`, `owned_rows`,
`memory_trees`). `GET /plugin-data/:id` returns the inventory (also for installed plugins, read-only) and,
for a plugin not installed, a `previewToken`: an HMAC (key = HMAC-SHA256 of the session signing key,
`idaria/plugin-data-preview/v1`) over id, selection (attributed inventory plus exactly the included
relations, `?include=a,b`, at most 200 names of 63 characters) and an expiry 10 minutes ahead. `DELETE
/plugin-data/:id` takes `{ confirm: "<plugin id>", previewToken, include? }` and requires: not installed
(`409 plugin_data.installed`), no SQL grant (`409 plugin_data.sql_granted`), an audit store (`503
plugin_data.audit_unavailable`), a valid token, no kernel or contested relation included, and a recomputed
inventory equal to the preview (`409 plugin_data.inventory_changed`); estimated counts bind only as
estimated.
*Source: ADR 0425 D2.*

<a id="plg-103"></a>**PLG-103** — Stable codes, body `{ code, message }`, never database text:
`plugin_data.invalid_id`, `invalid_body`, `confirm_mismatch` (400); `preview_invalid` (400, or 409 when
expired); `include_invalid`, `other_plugin_installed`, `installed`, `sql_granted`, `inventory_changed`,
`busy` (lock timeout), `dependent_objects`, `declarations_pending` (409); `audit_unavailable`,
`unavailable`, `known_ids_incomplete`, `database_rights_missing`, `timeout` (503); `read_failed`,
`audit_failed` (nothing deleted), `purge_failed` (rolled back), `outcome_unknown` (`COMMIT` failed)
(500). Success answers 200 with what was dropped or emptied, the memory and object outcome,
`memory_unavailable`, `followup_audit_failed` and `person_data_declarations_deleted`.
*Source: ADR 0425 D2; ADR 0426 D2.*

<a id="plg-104"></a>**PLG-104** — The purge and the migration runner take a second advisory lock per plugin
namespace (namespace 4421, keyed by `hashtext` of the blueprint schema name, the blueprint setup lock)
before the ledger lock (4420); only the user purge's plugin layer holds several plugins' locks. The
"not installed" recheck inside the transaction is best effort (`installed.json` is not transactional).
All SQL runs in one transaction (lock wait 2,000 ms, statement 30,000 ms); migration files and memory are
read before the locks. Audit `plugin.data_purge` (`before` = the selection, actor from the session) is
written in the same transaction, so a failed audit deletes nothing; then the plugin's declaration rows
are deleted. No audit store (no Postgres) means no purge, memory included. Any error rolls back with a
stable code; a connection whose `ROLLBACK` or `COMMIT` failed is destroyed; a failed `COMMIT` answers
`500 plugin_data.outcome_unknown`. An unavailable memory store is logged and reported
(`memory_unavailable`), and no tree is deleted.
*Source: ADR 0425 D3.*

## Reinstall with kept data

<a id="plg-105"></a>**PLG-105** — `PUT /installed/:id/grants` with `sql: true` and no SQL grant on record
answers `409 runtime.sql_existing_data` with a summary while leftover database data exists (attributed,
unattributed and outside-prefix relations, blueprint schema or roles, owned rows, declared tables; not
contested ones or ones under an installed plugin's prefix), unless the body says `adopt_existing_data:
true`, recorded as `after.sql.adopted_existing_data`; unreadable state is `503
runtime.sql_existing_data_unreadable`. Bundled plugins on the dated SQL ramp adopt old rows unasked
(accepted, #2574). The install job notes `existing_data: true` on the missing `sql` entry.
*Source: ADR 0425 D4; ADR 0441.*

<a id="plg-106"></a>**PLG-106** — `POST /api/v1/install/plugins/:id`, after the existing gates and before
the job exists, asks about kept data: memory trees of the 0425 set (existence scan only), rows in the
plugin's owned kernel tables (exact count under 2,000 ms, else the estimate, which counts as rows, as does
a `null`), and object files (rows with a storage key; a count that does not finish is `null` and counts);
SQL relations are not part of it. The whole check has 10 s; a failed or late read is `503
install.kept_data_unreadable` and no job. Kept data answers `409 install.kept_data` with `details: {
kept_data: { memory_trees: [{ path, kind }], kernel_tables: [{ name, rows, estimated }], object_files } }`
(`kind` ∈ `plugin_wide`, `agent_scope`, `claimed_tree`; names, paths and counts only). Resend with
`adopt_kept_data: true` (ignored without kept data) or purge first. `POST /api/v1/install/jobs/:id/configure`
checks again: new kept data without adoption cancels the job (`409 install.kept_data`), a failed read answers
503 and leaves the job open; an adopting job's
`plugin.install` audit row carries `after.adopted_kept_data`. Profile apply skips such a plugin (reason
`kept_data`, or `kept_data: null` when the check fails), never answering 503. Boot seeding and provider
switches ask nothing; without a memory store there is no memory to adopt. `lifecycle.uninstall_policy` is
deprecated: accepted, never evaluated, one notice per plugin and process. Known deviation: see [#2810](https://github.com/byte5ai/idaria/issues/2810).
*Source: ADR 0441 D1–D6; ADR 0425 D5.*

<a id="plg-107"></a>**PLG-107** — Accepted by the owner: data stays until an administrator deletes it, so an
administrator who only uninstalls keeps personal data; a contested relation's rows can attach to a new
installation unasked; the purge does not reach graph entities and facts; memory and files go outside the
SQL transaction; attribution needs the package and the ledger in the database; contested relations need
manual database work; including an unattributed relation rests on the administrator's judgement; without
Postgres plugin memory cannot be purged here; a blueprint plugin's agents remain disabled without process
data; without `CREATEROLE` a blueprint plugin's data cannot be purged; authors cannot ask for their data to
go with the plugin; a plugin with owned kernel tables and a SQL grant is asked twice; the check and the
activation leave a gap (narrowed by the configure re-check); a memory store not yet published reads as no
memory; an unreadable store blocks the install.
*Source: ADR 0425; ADR 0441.*
