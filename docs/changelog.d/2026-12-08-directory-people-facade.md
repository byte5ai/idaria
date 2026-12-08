### Added — `directoryPeople@1`: plugins resolve directory people by mail (ADR 0416, 2026-12-08)

A plugin that declares `permissions.directory: { resolve: [email] }` (and
`optional_requires: [directoryPeople@^1]`) turns mail addresses it already holds into people of
the synced Entra directory: mail first, the UPN only for an address nobody has as mail; one active
person or a typed reason (`not_found`, `ambiguous`, `inactive`, `invalid_email`); a directory that
cannot answer says why (`not_declared`, `no_directory`, `never_synced`, `invalid_request`,
`quota_exceeded`, `failed`). A person is named by `personId`, `tenantId` and `objectId` only.
`currentTurnPerson()` answers the active directory person the current turn answers, from the
kernel's record of the turn (new `AgentTurnIdentity.directoryPersonKey`, not a turn-scope field).
The facade reads the store only, is frozen per calling plugin, and no plugin may provide or wrap
the name (ADR 0408). After the security review of #2567 (finding 9) a plugin may ask about at most
`DIRECTORY_RESOLVE_DAILY_LIMIT` (new env, default 2000) distinct addresses per UTC day; repeats
are free; each call logs counts, never addresses. An update that newly declares
`permissions.directory` needs the operator's confirmation (reason `adds_directory`). New store
read `DirectoryStore.findByAddresses`; no migration. `PG_TEST_FLOOR` 969 → 971.
