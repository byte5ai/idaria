### Changed — the user purge and the plugin data purge share their evidence (ADR 0426 K5, 2026-12-08)

ADR 0426 and ADR 0425 now read each other. A table a plugin names in its stored person-data
declaration (`plugin_person_data_declarations`, withdrawn rows included while the table
exists) is evidence (e) of ADR 0425's attribution: under the plugin's own prefix it is
attributed (`evidence: "declaration"`) and dropped by `DELETE /api/v1/admin/runtime/plugin-data/:id`;
outside every prefix it is `named_outside_prefix` and goes only when the operator includes it
by name. It is contested when another plugin's migration or declaration names it, when it lies
under an installed plugin's prefix, or when only the declaration names it under the longer
prefix of another known id (`foreign_prefix`). This closes ADR 0425's residual for tables a
plugin creates at runtime (integration-notion's `notion_pages`) once the plugin declares them.
Plugins with a stored declaration count as known ids; a failed read of the declarations marks
the inventory `known_ids_incomplete`, and the purge is refused (503) rather than run on a
partial claim map.

The plugin data purge deletes the plugin's declaration rows in its transaction, after its
audit row. The inventory carries `person_data_declarations` (preview and the audit row's
`before`), the result and the follow-up audit row `person_data_declarations_deleted`. The
preview token's canonical form moved to `v: 3`; a token issued before the update fails with
`409 plugin_data.inventory_changed` and needs a new preview.

The user purge's `plugin_data_undeclared` warning now also counts tables outside every prefix
that a plugin's applied migrations create and its declaration does not cover (channel-teams'
`teams_question_cards`), from ADR 0425's migration scan (`buildEvidenceIndex`, cached per file)
and ledger read. Its plugin layer now takes ADR 0425's namespace lock keys
(`pluginNamespaceLockKey`) and uses ADR 0425's object-store rules (`pluginDataObjects.ts`)
instead of its own copies; no behaviour change. ADR 0426 D4 notes that the user purge is the
one path that holds several plugins' namespace locks, always in plugin-id order. No migration,
no plugin-api change.

Review follow-up: the longest prefix owns a name in both purges — a declared
`plg_acme_tool_x_votes` of `@acme/tool-x` is no longer contested because `@acme/tool` is known
(a longer or the same folded prefix still contests). The user purge contests a declared
shared-schema table that another catalog package's migration files create, and — outside the
declaring plugin's prefix — also when the catalog scan failed or another package's migrations
cannot be read. D6 reads each ledger in its own savepoint under a 500 ms `lock_timeout`; a
ledger it cannot read (lock, timeout, dropped table) and a catalog scan that fails no longer fail
the erasure, they are named (`plugin_ledger_unreadable`, `plugin_evidence_unavailable`; preview
`ledgerUnreadable`, `evidenceUnavailable`; audit `pluginLedgerUnreadable`,
`pluginEvidenceUnavailable`). ADR 0425 side: includable entries carry `evidence` (`migration`,
`ledger`, `declaration` or `null`) in the preview, the audit row and the digest; the declaration
count is taken inside the inventory's transaction with the DELETE's predicate
(`public.plugin_person_data_declarations`); a plugin whose newest declaration is still pending in
the lazy store is refused with `409 plugin_data.declarations_pending`; `GET /plugin-data` lists a
plugin whose only leftover is its declarations, with `person_data_declarations`. Declared tables
now count as existing data for the first SQL grant (`409 runtime.sql_existing_data`) and for the
install hint (`hasLeftoverSqlData`).
