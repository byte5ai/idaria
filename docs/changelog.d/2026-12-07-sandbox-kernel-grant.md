### Fixed — plugin sandboxes and the kernel-capability grant: ownership, teardown, bounded reads (2026-12-07)

Follow-ups of ADR 0407 (#2521–#2524, idaria-admin#51, kernel part).

- **Publish ownership and turn-less calls (#2521).** Without a `GrantStore`, `publish` and `publish_rollback` ran without the ownership check, so any scope could roll back or redeploy another scope's app. The access-checked wrappers now always run; without sharing only the owner passes. `execute`, `publish` and `publish_rollback` resolve their scope through one helper (`resolveSandboxScopeKey`) and refuse a call outside any turn unless the kernel states the scope, instead of putting every turn-less caller into one shared `unscoped:no-turn` sandbox.
- **Plugin sandbox teardown (#2522).** Uninstall, and a consent change that revokes `kernel:sandbox`, remove the plugin's own container (scope `plugin:<id>`), best effort and logged. A container that cannot be removed stays listed in `/admin/sandboxes`. The `docker rm` step is shared with that admin view (`removeSandboxContainer` in `@idaria/sandbox`).
- **Grant read (#2523).** The tool-invoke gate reads the operator's grant only for a call on the plugin's own account (no agent decides it), and gives up after 2 s (`KERNEL_CAPABILITY_GRANT_READ_TIMEOUT_MS`): a failed or slow read refuses the call with the usual reason and logs why.
- **`onMigrate` (#2524).** The migration context is built without the grant store, so kernel capabilities are not available in `onMigrate`, which runs before the operator granted the new version. Boilerplate guides and ADR 0407's More Information say so.
- **Stale grants panel (idaria-admin#51, kernel part).** `GET …/installed/:id/grants` answers `revision`, a digest of the consent on record. A `PUT` that sends it back is refused with 409 `runtime.grants_stale` (carrying the current `revision`) when the consent changed since, and with 503 `runtime.grants_unreadable` when it cannot be read; a `PUT` without `revision` behaves as before. The admin UI still has to send it.

No migration, no new ENV variable.
