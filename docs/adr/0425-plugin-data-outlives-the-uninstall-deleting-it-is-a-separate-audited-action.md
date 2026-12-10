# 0425 — Plugin data outlives the uninstall; deleting it is a separate, previewed and audited operator action

## Status

Proposed — superseded in part by [ADR-0441](0441-a-reinstall-asks-before-it-adopts-kept-memory-kernel-rows-and-files.md) (D4: kept memory, kernel rows and files)

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision on issue #2574 (option B: the uninstall keeps the data,
  deleting it is a separate action)
- **Supersedes:** —

## Context and Problem Statement

A plugin manifest can carry `lifecycle.uninstall_policy` with the keys `entities`, `memory` and
`secrets`. No code reads it, and it has no key for database tables. The core boilerplate and
two reference plugins still ship the field, so authors and operators take it for a rule the
kernel follows.

What `InstallService.uninstall` (`middleware/src/plugins/installService.ts`) does today:

- **Deleted:** the plugin's secrets, its operator grants, its own sandbox, its contributed
  workflow templates and its registry entry.
- **Kept:**
  - the `plg_<plugin>_*` tables in the shared schema, including the migration ledger
    ([ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md));
  - an archetype plugin's schema and its two roles
    ([ADR-0015](0015-agent-archetypes-and-archetype-plugins.md),
    [ADR-0166](0166-archetype-plugin-database-roles-are-opt-in.md));
  - the plugin's memory trees;
  - the rows in the plugin-owned kernel tables
    ([ADR-0255](0255-granted-graphpool-covers-only-the-plugins-own-tables.md)).

Two things follow. A reinstall under the same id that gets a new SQL grant finds the old ledger
"applied", so the old rows attach to the new installation without anyone being asked. And the
operator has no tool to erase what a removed plugin left, while the uninstall dialog promises
only that secrets are deleted.

Issue #2574 asks: what happens to a plugin's data when the plugin is uninstalled, who decides
it, and how is the data deleted?

## Decision Drivers

- The data belongs to the operator. A plugin author's manifest line must not set the default
  for deleting it.
- Uninstall is also a troubleshooting and reinstall step. It must stay reversible: no
  irreversible deletion tied to it.
- Personal data left by a removed plugin needs a way to be erased.
- A deletion shows what it will remove before it runs, deletes exactly that, and is on record
  with a named operator (precedent: the memory purge,
  [ADR-0120](0120-memory-purge-is-complete-previewed-and-audited.md)).
- A reinstall must not attach old rows silently.
- A manifest field that nothing evaluates is a false promise.

## Considered Options

- **A — Honour a policy inside the uninstall:** add `database: keep | delete` to
  `uninstall_policy` and evaluate the field when the plugin is uninstalled.
- **B — The uninstall keeps the data; deleting it is a separate operator action** with a
  preview, a typed confirmation and an audit entry.
- **C — Drop the field and document that data stays.**

## Decision Outcome

Chosen option: **B** (owner decision on issue #2574), because it keeps the uninstall
reversible, leaves the decision about operator data with the operator, and still gives a way
to erase what a removed plugin left.

### D1 — What belongs to a plugin id (`pluginDataInventory`)

Attribution is by evidence, not by name prefix.

- **A relation belongs to plugin X only if one of these holds:**
  - (a) it is the ledger named in X's manifest (`permissions.sql.ledger`, read from the
    package in the catalog);
  - (b) it is the target of a `CREATE TABLE`, `CREATE VIEW`, `CREATE MATERIALIZED VIEW` or
    `CREATE SEQUENCE` in a migration file of X's package **that X's own ledger records as
    applied**. The ledger is read inside the purge's transaction; with no ledger in the
    database there is no (b) evidence. For a plugin that owns its database
    ([ADR-0166](0166-archetype-plugin-database-roles-are-opt-in.md)) only names written
    `public.<name>` count: its unqualified names live in its own schema, which goes whole;
  - (c) it is X's archetype schema or one of its roles;
  - (d) it is listed in `PLUGIN_OWNED_KERNEL_RELATIONS[X]`. Then only its rows are deleted.
- **Kernel relations are never attributed** to a plugin, and the operator can never include
  one (below). (d) is the only way the purge touches a kernel table.
- **How migration files are read.** Comments, string literals (`'…'`, `E'…'`) and
  dollar-quoted bodies are masked before matching, so a `CREATE TABLE` in a function body or
  an `EXECUTE` string is not read. `TEMP` relations are ignored. A name must end at an
  identifier boundary. A file that fails any of this, that mentions `search_path`, that is
  a JS migration or that is too large contributes nothing and yields a warning in the
  inventory. Parsed files are cached per path, size and modification time.
- **Contested.** Kept, listed with its reason, never includable. A name is contested when
  - X has its own evidence for it and another plugin in the catalog also claims it under
    (a) or (b) (all its files, applied or not). A name only another plugin claims, without
    evidence of X's own, is not part of X's inventory at all;
  - it starts with `plg_` but lies outside X's own prefix;
  - it lies under the prefix of an **installed** known id (`plg_foo_bar_*` while
    `foo-bar` is installed), with evidence or without;
  - it lies outside any prefix while an installed plugin has migrations the scanner cannot
    read (JS or unparsed files): such a name may be that plugin's.
- **Named outside the prefix.** A name X's evidence (b) gives that does not start with
  `plg_` (channel-teams' `teams_question_cards`) is listed as `named_outside_prefix` and
  **kept by default**, like an unattributed relation. The operator may include it by name.
- **Unattributed.** A relation under `plg_<folded X>_` that (a) to (d) do not attribute is
  unattributed. The folding is `sanitizedPluginPrefix`
  (`middleware/src/platform/pluginSqlGrants.ts`). Such relations are listed and **kept by
  default**. The operator may include them one by one, explicitly.
- **A `plg_` namespace with no known id** is purged the same way: the operator names an id
  that folds to it, and only the relations the operator includes are deleted.
- **Tables without the `plg_` prefix** are found through (b), as long as the package is in the
  catalog. Example: channel-teams keeps its own tables without the prefix
  (`teams_question_cards` and others) and creates them in its migration files. They are
  `named_outside_prefix` and need an explicit include. Without the package the inventory says
  `package_missing`, and such tables cannot be found.
- **Tables a plugin creates at runtime are not attributed.** `@idaria/integration-notion`
  creates `notion_pages`, `notion_chunks` and `notion_index_meta` with
  `CREATE TABLE IF NOT EXISTS` in its code, and its ledger has no migrations. Rule (b) cannot
  see them. ADR-0426 closes this with a table declaration in the manifest
  (`permissions.sql.tables`) that also feeds attribution.
- **Attributed tables, views and sequences** are deleted with `DROP`, the migration ledger
  included.
- **Archetype schema and roles.** The schema `plg_<folded>` and the roles
  `idaria_plg_<folded>_rt` and `idaria_plg_<folded>_mig`: `DROP SCHEMA … CASCADE`, then
  `DROP OWNED BY` and `DROP ROLE`. Without `CREATEROLE` the whole action fails closed and
  nothing is deleted (`database_rights_missing`). Before the `CASCADE` the purge reads
  `pg_depend`: an object outside the schema that depends on something in it (a view in
  `public`, a foreign key, a column default) refuses the purge with `dependent_objects`
  instead of being dropped with it. So does an object the archetype roles **own** outside
  their schema in this database (`DROP OWNED BY` would take it although the preview never
  listed it; setup does not allow it, a later manual grant could). **Roles are cluster-wide:** a role that owns objects or
  holds rights in another database of the same server cannot be dropped, and the purge then
  fails closed (`dependent_objects`) without touching anything.
- **Archetype plugins are flagged in the preview:** their agents stay disabled
  ([ADR-0015](0015-agent-archetypes-and-archetype-plugins.md)), and after the purge their
  process data is gone.
- **Plugin-owned kernel tables** (`PLUGIN_OWNED_KERNEL_RELATIONS`: channel-teams `teams_*`,
  dev-platform `dev_*`). Their rows are deleted with **one** `TRUNCATE a, b, …` without
  `CASCADE`, so foreign keys between them (a dev-platform gate pointing at a plan artifact) do
  not depend on an order. A table outside the set that references one of them refuses the
  purge (`dependent_objects`). The tables stay, because kernel migrations would not create
  them again.
- **Object-store files behind plugin-owned rows.** Rows in a plugin-owned kernel table can
  point at files in the object store: `teams_attachments.storage_key`
  ([ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md)). The purge collects those keys inside the transaction, before it
  deletes the rows, and deletes the objects **after** the commit. Only keys under the Teams
  attachment prefix (`TEAMS_ATTACHMENT_KEY_PREFIX`, default `teams-attachments/`) are deleted,
  and none a kernel row still references (`datasets.source_storage_key`,
  `generated_objects.storage_key`, `attachment_scope_bindings.storage_key`). This is best
  effort, like memory: counts are in the result; every key left in place (skipped, failed,
  no store that deletes) is named in the second audit entry (`after.objects.keys_left`) and
  nowhere else. Logs carry counts only.
- **Memory trees.**
  - `/memories/agents/<id>` and `/memories/orchestrators/<every slug>/plugins/<id>`, plus the
    legacy prefix;
  - the top-level trees the plugin claimed under
    [ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md): those with a
    claim record `/memories/_plugin-trees/<tree>.json` naming the plugin, and those the legacy
    owner map (`LEGACY_MEMORY_TREE_OWNERS_2026_11_26`) gives it. The tree and its claim record
    are both deleted. A claim record for a name no plugin may declare
    (`isDeclarableMemoryTree` fails, e.g. `agents`) is skipped with a warning.

  Memory is deleted recursively **after** the SQL commit, because it lives in a different
  store. Partial failures are reported in the result and in a second audit entry.
- **Not covered, on purpose.**
  - Knowledge-graph entities and facts the plugin wrote into its declared entity systems
    ([ADR-0167](0167-plugin-entity-writes-stay-in-declared-entity-systems.md),
    [ADR-0169](0169-undeclared-plugins-write-no-entities-or-facts.md)).
  - Secrets: the uninstall already deletes them.
  - Persons: the user purge reaches them
    ([ADR-0186](0186-user-purge-erases-one-person.md),
    [ADR-0262](0262-user-purge-covers-linked-identities-and-ends-account-sessions.md)).
    Personal columns in plugin tables are the subject of ADR-0426 ("user purge reaches plugin
    data", reserved).
- **Row counts** are exact under a short `statement_timeout`. Otherwise (timeout, no read
  right, a materialized view not yet populated) they are estimated from `reltuples` and
  marked "≈". The listing (`GET /plugin-data`), the install hint and the grant check of D4 use
  estimates only and skip the memory scan.
- **Known ids** come from the catalog, the installed registry, `plugin_sql_grants`, the
  built-in opt-outs and the keys of `PLUGIN_OWNED_KERNEL_RELATIONS`. If any source cannot be
  read, reads mark the inventory `known_ids_incomplete` and a purge is refused with
  `503 plugin_data.known_ids_incomplete`.

### D2 — Routes

All three sit on the router `/api/v1/admin/runtime` and need a session.

- **`GET /plugin-data`** lists the uninstalled known ids that have own-prefix relations, a
  ledger, an archetype schema or roles, rows in owned kernel tables, or memory trees, plus the
  `plg_` names (relations, schemas, roles) no known id accounts for. A catalog package whose
  only link to data is rule (b) outside its prefix is not listed. Each listed plugin carries a
  summary from planner estimates only: relation counts, an estimated row total
  (`estimated_rows`, `rows_estimated: true`), `has_archetype`, `owned_rows` and
  `memory_trees`, so the UI can show "≈ rows" without fetching every inventory.
- **`GET /plugin-data/:id`** returns the inventory: attributed, contested and unattributed
  relations, memory trees, and `package_missing` where it applies. It answers for installed
  plugins too (read-only), so the uninstall dialog can say what stays. Only when the plugin is
  not installed does it also return a `previewToken`: an HMAC over the id, the selection (the
  attributed inventory plus exactly the unattributed or outside-prefix relations the operator
  included, `?include=a,b`) and an expiry 10 minutes ahead. The MAC key is HMAC-SHA256 of the session signing key with the
  label `idaria/plugin-data-preview/v1`, domain-separated like the login-device cookie.
- **`DELETE /plugin-data/:id`** takes `{ confirm: "<plugin id>", previewToken }` and the same
  explicit includes. It checks that
  - the plugin is not installed (`409 plugin_data.installed`),
  - it has no SQL grant,
  - an audit store exists (`503 plugin_data.audit_unavailable`, D3),
  - the token is valid for this selection,
  - no included relation is a kernel relation or contested, and
  - a recomputed inventory equals the previewed one (`409 plugin_data.inventory_changed`).
  Estimated row counts bind only as "estimated", because `reltuples` moves on its own.
- **Stable codes** (`{ code, message }`, never database text), for the UI to rely on:

  | Code | Status | When |
  |---|---|---|
  | `plugin_data.invalid_id` | 400 | the `:id` is not a plugin id |
  | `plugin_data.invalid_body` | 400 | DELETE body is not `{ confirm, previewToken, include? }` |
  | `plugin_data.confirm_mismatch` | 400 | `confirm` is not the id |
  | `plugin_data.preview_invalid` | 400 | token malformed, forged, for another id, or for another `include` list |
  | `plugin_data.preview_invalid` | 409 | token expired |
  | `plugin_data.include_invalid` | 409 | an included name is not unattributed or outside-prefix (GET and DELETE) |
  | `plugin_data.other_plugin_installed` | 409 | an included name lies under an installed plugin's prefix |
  | `plugin_data.installed` | 409 | the plugin is installed |
  | `plugin_data.sql_granted` | 409 | a SQL grant row exists |
  | `plugin_data.inventory_changed` | 409 | the recomputed inventory differs from the preview |
  | `plugin_data.busy` | 409 | lock timeout |
  | `plugin_data.dependent_objects` | 409 | a foreign object depends on what would be dropped or emptied |
  | `plugin_data.audit_unavailable` | 503 | no database, so no audit store |
  | `plugin_data.unavailable` | 503 | no database (reads) |
  | `plugin_data.known_ids_incomplete` | 503 | a known-id source could not be read; the purge is refused |
  | `plugin_data.database_rights_missing` | 503 | the kernel's role may not drop schema or roles |
  | `plugin_data.timeout` | 503 | statement timeout |
  | `plugin_data.read_failed` | 500 | an inventory could not be read |
  | `plugin_data.audit_failed` | 500 | the audit row could not be written; nothing deleted |
  | `plugin_data.purge_failed` | 500 | any other error; rolled back, nothing deleted |
  | `plugin_data.outcome_unknown` | 500 | `COMMIT` failed: the purge may or may not have run |

  A successful purge answers `200` with what was dropped and emptied, the memory and object
  outcome, `memory_unavailable` when the memory store could not be read, and
  `followup_audit_failed` when the second audit entry could not be written.

### D3 — Procedure

- **Lock.** A second advisory lock per plugin namespace: lock namespace 4421, keyed by
  `hashtext(<archetype schema name>)` (`archetypeDatabaseNames(id).schema`, digest-fitted for a
  long id). That is exactly the lock of the archetype database setup (ADR-0166), for every id:
  a purge also waits for a running archetype setup. No path holds this lock and waits for
  another plugin's. The plugin migration runner takes it before its existing
  ledger lock, which stays as
  [ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md)
  describes it (namespace 4420, keyed by the ledger name). The purge transaction takes the
  new lock too. This lock guards against a concurrent activation that runs migrations or the
  archetype setup; rows in plugin-owned kernel tables and memory trees are guarded only by
  the registry recheck below.
- **The registry recheck is best effort.** "Not installed" is checked again inside the
  transaction, but the installed registry is `installed.json`, which is not transactional.
  The recheck narrows the window; it does not close it. The lock does.
- **One transaction.** All SQL parts run in one transaction, with lock and statement timeouts
  like the migration runner (ADR-0050). The packages' migration files and the memory trees
  are read **before** the locks are taken; the inventory read under the lock uses that memory
  reading and the ledger as it is then.
- **Audit inside the transaction.** A new audit action `plugin.data_purge` is written in the
  same transaction: `before` is the selection that is deleted, the actor comes from the
  session. If the audit write fails, nothing is deleted.
- **After the commit.** Two stores are outside the transaction and are cleaned best effort,
  in this order of collection: the object-store keys collected from plugin-owned rows (D1)
  and the memory trees. What could not be deleted is named in the result and in a second
  audit entry.
- **No audit store, no purge.** Without Postgres there is no audit store, and the action is
  refused with `503 plugin_data.audit_unavailable`, memory trees included. This is stricter
  than [ADR-0120](0120-memory-purge-is-complete-previewed-and-audited.md), which purges with
  the warning `audit_unavailable`, and it is deliberate: deletion without an audit row is not
  offered here.
- **No cascade into foreign objects.** Relations in the shared schema are dropped without
  `CASCADE`; a foreign object that depends on one makes the purge fail closed
  (`dependent_objects`). Only the archetype schema, which the plugin owns whole, is dropped
  with `CASCADE`.
- **Errors.** Any error rolls the transaction back. The response carries a stable code and no
  foreign error text. A connection whose `ROLLBACK` or `COMMIT` failed is destroyed, not
  returned to the pool. A failed `COMMIT` answers `500 plugin_data.outcome_unknown`, never
  "nothing deleted".
- **Memory store unavailable.** The cause is logged; the inventory, the result and the second
  audit entry carry `memory_unavailable`, and no tree is deleted.

### D4 — Reinstall and re-grant with leftover data

- **`PUT /installed/:id/grants` with `sql: true`**, when no SQL grant is on record for the
  plugin (a first grant, or a re-grant after a revoke), answers `409 runtime.sql_existing_data`
  with a summary while the plugin has leftover database data, unless the body says
  `adopt_existing_data: true`. The adoption is recorded in the `plugin.grants_change` audit
  entry (`after.sql.adopted_existing_data`).
- **What counts as leftover data here:** attributed, unattributed and outside-prefix relations
  (D1), an archetype schema or roles, and rows in owned kernel tables. Contested relations do
  not count, nor unattributed or outside-prefix ones that also lie under an installed
  plugin's prefix: they may belong to that plugin and would otherwise block every re-grant.
  Memory and object-store files do not count either.
- **"No grant on record"** comes from the grant snapshot the route reads anyway. If that read
  fails, the grant store is asked directly; if that fails too, the grant answers
  `503 runtime.sql_existing_data_unreadable`.
- **Bundled plugins on the dated ramp** (`LEGACY_SQL_GRANTS_2026_08_20`, ADR-0050) have no
  grant step, so the question is never asked, also not when an operator sends a grant for one
  anyway. This is an accepted residual risk.
- **Install job.** Its `activation_state` notes "data from an earlier installation exists" when
  the SQL grant is missing and leftover data exists.

### D5 — Manifest

- `lifecycle.uninstall_policy` is deprecated. It is still accepted and never evaluated. The
  loader logs a notice once.
- The core boilerplate and the reference plugins drop the field.
- `@idaria/plugin-api` does not change (its API snapshot stays as it is). The starter docs
  follow in a separate PR.

### D6 — Operator UI (`byte5ai/idaria-admin`, separate PR)

- The uninstall dialog says what stays.
- A view "data of uninstalled plugins" offers the preview and the delete. The operator types
  the plugin id to confirm.
- The grant dialog shows an "adopt existing data" checkbox when the grant answers
  `409 runtime.sql_existing_data`.

### Consequences

- 🟢 **Good:** An uninstall stays reversible. Reinstalling a plugin after troubleshooting
  brings its data back, and the operator is asked before old rows attach.
- 🟢 **Good:** The operator has a tool to erase a removed plugin's tables, schema, roles, rows
  and memory trees, and sees the list before anything is deleted.
- 🟢 **Good:** What was previewed is what is deleted: a changed inventory refuses the delete.
- 🟢 **Good:** Every data purge and every adoption of old data is on record with the operator
  who did it. A purge with no audit entry cannot happen.
- 🟢 **Good:** The manifest no longer promises a policy nobody enforces.
- 🔴 **Bad:** Data stays on the instance until an operator deletes it. An operator who only
  uninstalls keeps personal data without noticing, until the admin UI of D6 ships.
- 🔴 **Bad (accepted residual risk):** A bundled plugin on the dated ramp attaches old rows
  without a question (D4).
- 🔴 **Bad:** A contested relation does not raise the reinstall question (D4), so its rows can
  attach to a new installation unasked.
- 🔴 **Bad:** The purge does not reach knowledge-graph entities and facts the plugin wrote.
- 🔴 **Bad:** Memory trees and object-store files are deleted outside the SQL transaction. A
  failure there leaves the tables gone and part of the memory or files in place; the result
  and a second audit entry say so. For files the keys are then only in that audit entry,
  because the rows that named them are deleted.
- 🔴 **Bad:** Tables a plugin creates at runtime (`@idaria/integration-notion`: `notion_pages`,
  `notion_chunks`, `notion_index_meta`) are not attributed and, lacking the `plg_` prefix,
  cannot be included by hand either. They stay until ADR-0426 adds the manifest declaration
  `permissions.sql.tables`.
- 🟢 **Good:** Nothing is deleted because of its name alone. A relation goes only on evidence
  from the plugin's own package or on the operator's explicit include.
- 🔴 **Bad:** Attribution needs the package. When it is no longer in the catalog
  (`package_missing`), the ledger and the migration targets are not known: relations under the
  plugin's prefix can still be included by hand, but tables without the `plg_` prefix cannot
  be found at all.
- 🔴 **Bad:** A contested relation cannot be deleted through this action. It needs manual work
  on the database. The contested rules fail closed: an installed plugin with a migration the
  scanner cannot read makes every name outside a prefix contested.
- 🔴 **Bad:** Rule (b) needs the plugin's ledger in the database. When the ledger was dropped by
  hand, the plugin's other tables fall back to unattributed (under the prefix) or are not
  found (outside it).
- 🔴 **Bad:** Including unattributed relations by hand rests on the operator's judgement. A
  wrong include deletes another plugin's table; the preview, the typed id and the audit entry
  are the only guards. This holds for **installed** plugins too: a table an installed plugin
  creates at runtime outside any prefix (no migration names it) is not protected, and if an
  uninstalled package's migration names it, it shows as `named_outside_prefix` and can be
  included. Accepted until plugins declare their tables (ADR 0426).
- 🔴 **Bad:** An instance without Postgres cannot purge plugin memory trees through this
  action (D3).
- 🔴 **Bad:** After the purge of an archetype plugin its agents remain, disabled, without
  their process data. The preview says so.
- 🔴 **Bad:** An instance whose database role lacks `CREATEROLE` cannot purge an archetype
  plugin's data at all.
- 🔴 **Bad:** A plugin author can no longer express that the plugin's data should go with it.
- ⚪ **Neutral:** Follow-up work: the admin UI (D6), the starter docs (D5) and ADR-0426 for
  personal columns in plugin tables and the manifest table declaration.
- ⚪ **Neutral:** The preview token is stateless (HMAC), unlike the in-process token of
  ADR-0120. The recomputed inventory is what binds the delete to the preview.
- ⚪ **Neutral (deliberate difference to ADR-0120):** no audit store means no purge, instead
  of a purge with a warning.
- ⚪ **Neutral:** The migration runner takes one more advisory lock per run. Its ledger lock
  and ADR-0050 stay as they are.
- ⚪ **Neutral (rollout):** The kernel change and the admin-UI pin bump land in the same
  release, so `409 runtime.sql_existing_data` never reaches an operator whose grant dialog
  cannot answer it.

## Pros and Cons of the Options

### A — Honour a policy inside the uninstall

- 🟢 One step: the data is gone when the plugin is gone.
- 🟢 The existing field would get a meaning.
- 🔴 Irreversible deletion tied to an action operators also use for troubleshooting and
  reinstalls.
- 🔴 The plugin author would set the default for the operator's data.
- 🔴 A preview and a typed confirmation would have to move into every uninstall path.

### B — The uninstall keeps the data; deleting it is a separate action

- 🟢 Uninstall stays cheap and reversible.
- 🟢 The operator decides, with a preview and an audit entry.
- 🟢 The reinstall question (adopt or not) has one place: the SQL grant.
- 🔴 Two steps to remove a plugin completely.
- 🔴 Leftover data is the default and has to be shown to be noticed.
- 🔴 New kernel surface: an inventory that reads package migration files, three routes, an
  audit action and a second lock the migration runner takes.

### C — Drop the field and document that data stays

- 🟢 Nothing to build.
- 🟢 The false promise is gone.
- 🔴 Personal data stays with no tool to erase it.
- 🔴 A reinstall still attaches old rows silently.

## More Information

- Issue byte5ai/idaria#2574.
- Related:
  [ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md)
  (SQL grant, ledger namespace, migration runner),
  [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md) and
  [ADR-0166](0166-archetype-plugin-database-roles-are-opt-in.md) (archetype schema and roles),
  [ADR-0255](0255-granted-graphpool-covers-only-the-plugins-own-tables.md) (plugin-owned kernel
  tables, kernel relations, the `plg_` namespace),
  [ADR-0047](0047-built-in-plugins-seeded-reconciled-sticky-uninstall.md) (sticky uninstall of
  built-ins),
  [ADR-0120](0120-memory-purge-is-complete-previewed-and-audited.md) (preview and audit of a
  purge),
  [ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md) (plugin memory
  trees and their claim records),
  [ADR-0167](0167-plugin-entity-writes-stay-in-declared-entity-systems.md) and
  [ADR-0169](0169-undeclared-plugins-write-no-entities-or-facts.md) (entity systems),
  [ADR-0186](0186-user-purge-erases-one-person.md) and
  [ADR-0262](0262-user-purge-covers-linked-identities-and-ends-account-sessions.md) (user
  purge).
- [ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md) (object storage; `teams_attachments.storage_key`).
- ADR-0426 is reserved for the follow-up "user purge reaches plugin data". It also brings the
  manifest table declaration `permissions.sql.tables`, which feeds attribution (D1).
- Code this record builds on: `middleware/src/plugins/installService.ts` (`uninstall`),
  `middleware/src/platform/pluginSqlGrants.ts` (`sanitizedPluginPrefix`,
  `LEGACY_SQL_GRANTS_2026_08_20`), `middleware/src/platform/kernelSqlRelations.ts`
  (`PLUGIN_OWNED_KERNEL_RELATIONS`), `middleware/src/platform/archetypeDatabase.ts`
  (`archetypeDatabaseNames`), `middleware/src/platform/pluginMigrations.ts` (runner, lock and
  timeouts), `middleware/src/platform/memoryTrees.ts` (tree claims, legacy owner map), `middleware/src/routes/runtimeGrants.ts` (grants route),
  `middleware/src/auth/adminAuditLog.ts` (audit actions).
