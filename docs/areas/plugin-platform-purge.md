# Plugin platform — rules (the user purge reaches plugin data)

<!-- Part 9 of the plugin-platform spec; see plugin-platform.md for the list of parts. -->

**Code:** `kernel/packages/plugin-api/src/personData.ts`, `kernel/src/platform/pluginPersonData.ts`,
`…/personDataDeclarationStore.ts`, `…/kernelPersonData.ts`, `kernel/src/services/pluginPersonDataCatalog.ts`,
`…/pluginPersonDataSql.ts`, `…/pluginPersonDataPurge.ts`, `…/pluginPersonPaths.ts`, `…/personIdentityValues.ts`,
`kernel/src/routes/memoryPurgePluginData.ts`, `kernel/migrations/0149_plugin_person_data_declarations.sql`
**Decisions:** [ADR-0426](../adr/0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md)
the user purge reaches plugin data, [ADR-0425](../adr/0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md)
plugin data outlives the uninstall

## The declaration

<a id="plg-108"></a>**PLG-108** — A plugin declares its tables as `permissions.sql.tables: [{ name, person:
none | { keys, action, set?, free_text? } }]` and its person files as `permissions.memory.person_paths:
[<template>]` (plugin-api 1.137.0, read only by `parseSqlTablesDeclaration` and
`parsePersonPathsDeclaration`; at most 128 tables, 16 keys per table, 32 paths). It lists every table it
owns, also those without person data; an evidence table it does not list is undeclared. Only a plugin with
database access (`permissions.sql` with a ledger) or its own database may declare tables (otherwise the
activation fails, `sql_not_declared`); memory paths need none. It may declare a name under its own prefix,
a name its applied migrations create, or a name outside every `plg_` prefix; never a kernel relation
(`kernel_relation`) or a name under another plugin's prefix (`foreign_prefix`, also when a longer prefix of
another known plugin covers it: the longest matching prefix owns a name, and an equally folded other id
leaves it to neither). A name another plugin's evidence (any catalog package's migrations, applied or not;
unreadable evidence counts as a claim outside the declaring plugin's prefix) or keyed declaration claims is
`contested` and no purge touches it. A malformed declaration fails the activation before `activate()`
(code `person_data_invalid`); existence of tables and columns is checked at plan time.
*Source: ADR 0426 D1.*

<a id="plg-109"></a>**PLG-109** — Keys: `column` `^[a-z_][a-z0-9_]{0,62}$`; optional `json_path` (object keys,
at most one `"*"`, at most 8 segments of 128 characters); `form` from the closed list of PLG-112;
`channel` (`^[a-z][a-z0-9_-]{0,31}$`) only with `channel_user_id`. A row matches when any key matches. A
json column without `json_path` (`json_column_without_path`) or an array column (`array_column`) is found at
plan time. Actions: `delete` removes the row; `anonymize` applies `set` to named columns: `null`, `{ value }`
(a bound parameter, at most 200 characters) or `pseudonym` (one random `purged:<random>` value per run, 29
characters, the same in every table, written nowhere else). Under `anonymize` every key column needs a
`set` entry (`key_column_not_set`), a `json_path` key is replaced as a whole column (`json_key_pseudonym`
otherwise); `set` with `delete` is invalid. `free_text` names prose columns the kernel does not search.
Statements run in list order (child tables first; no foreign-key sorting). For a plugin with its own
database, unqualified names are its schema's tables, written under `SET LOCAL ROLE <migration role>`.
*Source: ADR 0426 D1.*

<a id="plg-110"></a>**PLG-110** — A `set` must fit the live table, else the table is unreachable for that
purge: longer than `varchar(n)`/`char(n)` (`set_too_long`); a unique index over a column written with a
fixed value or `null` under `NULLS NOT DISTINCT` and over no pseudonym column (`set_unique_conflict`); a
unique index over a pseudonym column checked on the data for that run (`set_unique_conflict`, or
`unique_check_failed` when the check fails). Expression parts of an index are not evaluated (a collision
there fails the purge with 23505). Further unreachable reasons: `column_missing`, `json_path_not_json`,
`set_type_mismatch`, `set_not_nullable`, `invalid_declaration`, `kernel_relation`, `sql_not_declared`.
Plugin-owned kernel tables are declared by the kernel in code (`KERNEL_PERSON_DATA_DECLARATIONS`):
`teams_attachments.user_id` (`aad_object_id`, `delete`, object column `storage_key`);
`teams_chat_refs.ref` at `user.aadObjectId` (`delete`); the `dev_*` actor columns (`created_by`,
`resolved_by`, `principal_ref`, `granted_by`; `aad_object_id`, `email`, `idaria_user_id`,
`channel_user_id`; `pseudonym`); `dev_job_events.payload` and `dev_job_artifacts.content` as unsearched free
text.
*Source: ADR 0426 D1.*

## Where it lives

<a id="plg-111"></a>**PLG-111** — `plugin_person_data_declarations` holds one row per plugin and target
(`table` | `memory_path`), the declaration as jsonb, the declaring version and `withdrawn_since`. It is
written at activation, after the migrations and before `activate()`; a failed write with a database fails
the activation. Before a database is bound the latest write per plugin is kept and flushed on the store's
first call with one (log `NOT stored yet`); every read (user purge plan, the plugin-data routes and purge)
flushes first; until written, the user purge warns `plugin_data_declarations_pending` and the plugin-data
purge refuses `409 plugin_data.declarations_pending`. The version activated last wins per target; a target
a newer version drops stays, marked withdrawn, and is used while the relation exists; a version declaring
nothing withdraws its rows. The declaration survives the uninstall; only the plugin-data purge deletes it.
For that purge every stored table declaration is evidence (e) and claims its table; a plugin with a stored
declaration is a known id. Without Postgres, memory path declarations come from installed manifests.
*Source: ADR 0426 D2.*

## Matching and execution

<a id="plg-112"></a>**PLG-112** — One value set per form from the purge plan: `idaria_user_id`; `account_id`
(`users.id` of the person's web identities); `channel_identity` (`<kind>:<id>` of every linked identity);
`channel_user_id` (raw id, optionally narrowed by `channel`); `aad_object_id` (the person's Teams
identities plus the Entra ids of their accounts); `principal` (`user:<channel-user-id>`);
`routing_principal` (`user:<kind>:<id>` with the channel-user kind `teams-aad`, `slack-user`, `discord-user`,
`whatsapp-phone` or `telegram-chat`; any other channel kind is used as is, e.g. `user:web:<id>`; and
`user:<e-mail>`); `email`. A key matches by equality;
`email`, `aad_object_id`, `principal` and `routing_principal` are compared without case. A selector `<kind>~<id>` with no known person still yields `channel_identity`,
`channel_user_id` and `principal`. JSON paths are bound as `text[]` parameters; no plugin string is
concatenated into SQL. Free text in a matched row goes with the row or its `set`; in other people's rows it
stays, and the preview names it (`plugin_free_text_not_searched`). Identifiers that are no idaria identity
(a GitHub login) are not matched.
*Source: ADR 0426 D3.*

<a id="plg-113"></a>**PLG-113** — The purge plan gains a plugin part, returned by the preview and resolved
again at delete. Counts are exact, each under 5 s (`PLUGIN_PURGE_COUNT_TIMEOUT_MS`); a failed count is
`null` and warned (`plugin_count_failed`), and the delete still runs. Preview `pluginData`: `rowCount`,
`tables` (plugin, table, action, rows, `withdrawn`), `unreachable`, `undeclared`, `countFailed`,
`declarationsPending`, `ledgerUnreadable`, `evidenceUnavailable`, `freeText`, `fileCount`,
`memoryPathCount`, `memoryPaths`; delete: `rowsDeleted`, `rowsAnonymized`, `tables`, `unreachable`,
`undeclared`, `filesDeleted`, `filesLeft` (a count), `memoryPathsDeleted`. Audit first: the `started` row
carries the planned counts, the final row the counts per plugin and table and the unreachable list; never
a value, pseudonym or object key. The plugin layer runs first, in one transaction over all plugins, taking
each plugin's namespace lock then ledger lock in plugin-id order (the one path holding several plugins'
locks). A statement failure rolls back everything with nothing deleted in any layer (`500
plugin_data_purge_failed`, audit `failed` with plugin, table or step and SQLSTATE); a lock timeout (55P03)
or a deadlock Postgres broke (40P01) answers `409 plugin_data_busy`, naming plugin and lock or table. One lock cycle stays possible (accepted): two
plugins sharing a ledger name share its ledger lock, so another path can take them in the opposite
order; the lock timeout or Postgres' deadlock detection ends it with nothing deleted. What is known
unreachable at plan time is listed, skipped and audited and never blocks the erasure.
*Source: ADR 0426 D4.*

<a id="plg-114"></a>**PLG-114** — `person_paths` templates have at least two segments, exactly one
placeholder naming a form, never in the first segment, no `.`, `..` or empty segment, at most 256
characters; their first segment must be a declared or legacy-owned top-level tree (else `foreign_tree`); accepted by the owner: person files in per-agent trees stay out of reach. Placeholder values of `email`, `aad_object_id`, `principal` and `routing_principal` are
lower-cased; a value that is no plain segment (empty, `.`, `..`, `/`, `\`, control characters, over 200
characters) is skipped. Matching files and subtrees are deleted (delete only); a file holding several
people is not reachable. Only the kernel's `teams_attachments` declaration names an object key column;
keys of matching rows are collected in the transaction and deleted after commit under the PLG-101 rules
(the remaining rows count as references); the audit records files left as a count.
*Source: ADR 0426 D5.*

<a id="plg-115"></a>**PLG-115** — A plugin with data by the PLG-98 inventory and no declaration for it is
named in preview, result and audit (`plugin_data_undeclared`, ids and table counts), and the purge runs. Its
tables there: its longest matching `plg_` prefix, its own schema, and tables outside all prefixes its
applied migrations create while the package is in the catalog. Each ledger is read in its own savepoint
under a 500 ms lock timeout; a failure skips that plugin and warns `plugin_ledger_unreadable`; a failed
catalog scan warns `plugin_evidence_unavailable`, the plan runs without migration evidence and plugin tables
outside their prefix are contested. A removed plugin without a stored declaration is reached by installing
a version that declares once, or by the plugin-data purge.
*Source: ADR 0426 D6.*

<a id="plg-116"></a>**PLG-116** — Accepted by the owner: a declaration is the author's statement, and a wrong
or missing column leaves data the preview reports as reached; free text naming the person in other rows
stays; an unfitting `set` skips the table for that purge; plugins without a declaration only warn; no
per-row conditions (a `teams_chat_refs` row of a group chat goes too); a running plugin is
not told and can write the person back; a manifest can declare an outside-prefix table that is not its own
and the purge then deletes the person's rows there under the kernel's role (bounded to plugins with
database access, kernel relations and evidenced names excluded); a stored declaration can make another
plugin's outside-prefix table contested for the plugin-data purge (fails closed).
*Source: ADR 0426.*

<a id="plg-188"></a>**PLG-188** — The purge builds SQL from declarations as data, never as code: a stored declaration is
re-read through `parseSqlTablesDeclaration` at every purge (failing: `invalid_declaration`); `pluginPersonDataSql.ts`
quotes every identifier and re-checks it against `PERSON_DATA_IDENTIFIER_PATTERN` before writing it (a failing check
throws); person values, `set` texts, the pseudonym and JSON path segments are bound parameters (`= ANY($n::text[])`,
`#>>`/`#>` with a `text[]` operand). On a plugin's own schema each statement runs under `SET LOCAL ROLE <migration
role>` with `RESET ROLE` right after, so no kernel read runs with the plugin's rights. The error text of `500
plugin_data_purge_failed` and `409 plugin_data_busy` names only plugin, table or step (lock, role, object
references) and SQLSTATE: no value, statement or driver message.
*Source: ADR 0426.*
Tested by: `test/pluginPersonDataSql.test.ts` › binds every value and path segment; identifiers are quoted · keeps a hostile json path segment a parameter · refuses an identifier outside the declaration grammar
Tested by: `test/pluginPersonDataBlueprint.pg.test.ts` › PG: counts and purges as the migration role, and is the kernel again afterwards
Tested by: `test/pluginPersonDataPurge.pg.test.ts` › PG: a failing statement rolls the whole layer back · PG: a plugin lock held elsewhere answers busy, naming the lock; nothing is deleted
