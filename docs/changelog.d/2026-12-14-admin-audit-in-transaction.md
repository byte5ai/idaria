### Fixed — admin changes commit together with their audit row, or not at all (2026-12-14)

Admin routes wrote a change, its second table, its revision claim and its row in the admin
audit trail one after another. When a later write failed, the earlier ones had already
committed: the account routes answered `500` for a change that had happened and a retry then
failed with `admin_users.email_in_use` or `admin_users.not_found` (#2998); most other routes
answered success while the audit trail missed the action. Every admin route that changes
Postgres rows now runs them in one transaction, the audit row included (ADR 0481, AUT-59). A
failed write answers an error, nothing has changed, and a retry works. In-memory follow-ups
(registry reload, policy and broker refresh, session notices, schedulers) run only after the
commit; vault, plugin registry file, Docker and external calls never run inside a transaction
and are ordered or compensated around it.

Covered: accounts and sign-in providers; agent settings, plugins, bindings, availability, delete
and purge, bots, teams, room access, consultation and discretion, triggers, kill switches and
reservations (AGT-83, AGT-84, AGT-112); Agent Builder graph, helpers, working modes, MCP servers,
grants, sources, OAuth clients, skill bindings, MCP catalog, skill promotion, credentials and
credential grants, channel bindings, public MCP key bindings (MCP-51, MCP-35, AUT-17, AUT-47,
BLD-14); plugin consent grants across all grant tables, install configure and uninstall, plugin
sources, default agents, routines, profile snapshots and rollback, sandbox teardown (PLG-137,
PLG-2, PLG-42, AGT-119, AGT-148, BLD-4, MEM-17); the Conductor's groups, templates, incidents,
run cancel, human-step answers and webhooks (CON-42); knowledge-graph merge and inconsistency
resolution, dataset import, chat uploads, chat-session saves, privacy field decisions and bulk
confirm/undo, builder drafts in SQLite (MEM-8, MEM-13, MEM-30, MEM-37, PRV-10, PRV-20, BLD-21,
BLD-25).

Behaviour an admin notices: when the audit trail cannot be written, these actions fail instead
of happening unrecorded. Uninstalling a plugin now fails when its grants cannot be purged,
instead of continuing. A failed read of the "before" state of an audit row fails the step
instead of recording `unknown`. A second concurrent resolution of the same duplicate or
inconsistency answers `already_resolved`. The `user.delete` row records
`after: { routines_owned }` (counted before the delete, `null` when unknown) instead of
`routines_deleted`/`routines_delete_failed`; the routines are deleted after the commit.

Left as before, with the reason in the area rule: the memory purge saga, the inbound webhook
ledger, the start of a discussion, topic reclustering (needs a knowledge-graph contract method),
the ownerless memory delete and unretire (audit row first; MEM-23, MEM-24), directory unlink,
orphaned chat assignment.

New building block: `withTransaction` / `transactionRunner` (`kernel/src/platform/transaction.ts`)
with `afterCommit`, `TransactionAbortedError` for a `COMMIT` Postgres turned into a rollback,
`recordAdminAuditInStep`, and `StepTransaction` exported by `@idaria/orchestrator` for package
stores. Stores join through an optional last `tx` argument; the shared pool is not patched. No
migration, no new environment variable.
