### Fixed — user and sign-in provider changes commit with their audit row (2026-12-14)

Creating, editing, disabling, deleting an account, resetting its password, and switching a
sign-in provider on or off answered `500` when the row in the admin audit trail could not be
written, although the change had already been made; a retry then failed with
`admin_users.email_in_use` or `admin_users.not_found` (#2998). These six routes now write the
change and its audit row in one database transaction (ADR 0481, AUT-59): a failed audit write
still answers `500`, but now nothing has changed and a retry works. Session notices, device
cookies, the sign-in backoff and the in-memory provider list follow only after the commit, so a
provider is no longer switched in memory when its setting could not be stored.

New building block for the routes that follow: `withTransaction` / `transactionRunner`
(`kernel/src/platform/transaction.ts`), with `afterCommit` for in-memory effects. Stores join a
step through an optional `tx` argument (`AdminAuditLog.record`, `UserStore.create`, `update`,
`deleteById`, `PlatformSettingsStore.set`); nothing patches the shared pool.

The `user.delete` audit row records `after: { routines_owned: <n> }`, counted before the delete
(`null` when the count failed), instead of `routines_deleted`/`routines_delete_failed`: the
routines are deleted after the commit, because that stops schedules and purges transcripts,
which a rollback could not undo. A failure there is logged. No migration, no new environment
variable.
