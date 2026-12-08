### Added — the user purge reaches plugin data through declared person tables (ADR 0426) (2026-12-08)

A plugin now lists every table it owns in `permissions.sql.tables` and, per table, the columns
that hold a person key (`column`, optional `json_path`, an identity `form`: `idaria_user_id`,
`account_id`, `channel_identity`, `channel_user_id`, `aad_object_id`, `principal`,
`routing_principal`, `email`) and what a user purge does to a matching row: `delete`, or
`anonymize` with `set` (`null`, `{ value }` or `pseudonym`); `person: none` marks a table without
person data. Per-person files in its own memory trees go under `permissions.memory.person_paths`
(`pairings/dm/{channel_user_id}.json`). plugin-api 1.133.0 adds the types and the one reader
(`parseSqlTablesDeclaration`, `parsePersonPathsDeclaration`); a kernel before it ignores both keys.
A malformed declaration, tables declared by a plugin that neither declares `permissions.sql` nor
owns its database (`sql_not_declared`), a kernel table, a name under another plugin's `plg_`
prefix (also a longer one that starts with its own), a keyed ledger or a path outside the
plugin's own trees fails the activation with the activation code `person_data_invalid` (readiness, admin UI). A
declaration written before the kernel's database is bound is kept and written on the store's
first call with one, before any purge reads; a kept write that fails is retried on the next call
and named by the purge (`plugin_data_declarations_pending`). Both runtimes store the declaration after the plugin's migrations
and before `activate()` in `plugin_person_data_declarations` (migration
`0149_plugin_person_data_declarations`): the version activated last wins per table, a table a
newer version drops keeps its last declaration with `withdrawn_since`, rows survive the uninstall.
The kernel declares `teams_attachments` (delete, by the sender's AAD object id, with the attachment
files behind `storage_key`), `teams_conversation_refs` (delete, `ref.user.aadObjectId`) and the
`dev_*` actor columns (anonymise; session `sub` or turn user id) itself. The user purge
(`/api/v1/admin/memory/purge`, axis `user`) runs this plugin layer first, in one transaction under
each plugin's namespace and ledger locks: the preview returns `pluginData` (rows per plugin and
table, files, memory paths), a failing statement rolls the layer back and stops the purge with
`500 plugin_data_purge_failed` and nothing deleted, a plugin lock held elsewhere answers
`409 plugin_data_busy`; tables in a plugin's own schema (ADR 0166) run as its migration role;
attachment files go after the commit (only
under `TEAMS_ATTACHMENT_KEY_PREFIX`, none a kernel row still references). Values are bound
parameters, jsonb paths bound `text[]`, identifiers from the catalog; the run's pseudonym is
stored nowhere. New warnings `plugin_data_undeclared`, `plugin_data_unreachable` (a table two
plugins claim with person keys — `person: none` claims nothing —, missing column, `set_too_long`,
`set_unique_conflict`, `unique_check_failed`, `sql_not_declared`, `json_column_without_path`,
`array_column`, …), `plugin_free_text_not_searched`, `plugin_files_left` (a count, never the
keys), `plugin_count_failed` (a count of the preview failed; plugin, table, SQLSTATE class),
`plugin_data_declarations_pending` (a declaration not stored yet; the purge still runs); the audit row's
`planned`/`deleted_detail` carry the plugin counts. No new environment variable. Not yet: the
admin UI section, the declaration as ADR 0425 attribution evidence (after #2648), and the
declarations in the Hub plugins.
