### Fixed — admin changes commit together with their audit row, or not at all (2026-12-14)

Admin routes wrote a change, its second table, its revision claim and its row in the admin
audit trail one after another. When a later write failed, the earlier ones had already
committed: the account routes answered `500` for a change that had happened and a retry then
failed with `admin_users.email_in_use` or `admin_users.not_found` (#2998); most other routes
answered success while the audit trail missed the action. Every admin route that changes
Postgres rows now runs them in one transaction, the audit row included (ADR 0482, AUT-114). A
failed write answers an error, nothing has changed, and a retry works. In-memory follow-ups
(registry reload, policy and broker refresh, session notices, schedulers) run only after the
commit; vault, plugin registry file, Docker and external calls never run inside a transaction
and are ordered or compensated around it.

Covered: accounts and sign-in providers; agent settings, plugins, bindings, availability, delete
and purge, bots, teams, room access, consultation and discretion, triggers, kill switches and
reservations (AGT-83, AGT-84, AGT-112); Agent Builder graph, helpers, working modes, MCP servers,
grants, sources, OAuth clients, skill bindings, MCP catalog, skill promotion, credentials and
credential grants, channel bindings, public MCP key bindings (MCP-63, MCP-35, AUT-17, AUT-47,
BLD-14); plugin consent grants across all grant tables, install configure and uninstall, plugin
sources, default agents, routines, profile snapshots and rollback, sandbox teardown (PLG-196,
PLG-197, PLG-42, AGT-119, AGT-148, BLD-4, MEM-17); the Conductor's groups, templates, incidents,
run cancel, human-step answers and webhooks (CON-74); knowledge-graph merge and inconsistency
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

Review follow-up. A step holds its row locks until the commit and touches memory, the vault and
the registry file around it, so requests that used to interleave harmlessly could now collide.
Fixed: sign-in provider toggles run one at a time (two overlapping disables could switch off
every provider); a refused webhook grace rotation puts both signing keys back; plugin source
changes, a server's MCP secret saves and an issuer's OAuth client saves run one at a time through
their vault clean-up, so a failed or finished change no longer undoes a later one; the OAuth
client secret is staged before the step instead of inside it; a routine's resume waits for an
open pause step and fails on a schedule the scheduler refuses, instead of answering `active` for
a routine that is not armed; a failed legacy conversion of `non_personal_fields` is taken back
whole, and only one bulk undo is admitted at a time; a consent change and an uninstall of the
same plugin exclude each other (`409 install.consent_in_flight`, `409 runtime.uninstalling`) and
a consent waits for the MCP reach-policy refresh; TLS trust is also put back when the registry
write fails, never onto a reinstalled plugin; a cleared channel binding ends its room access
before the registry reload. Lock order is now the same on both sides for run cancel and
human-step answer, agent delete and team change, MCP allowlist and server status, graph
resolution and direct deletion, which could deadlock into a `500`. Reads inside a step run on
the step's connection (MCP servers for the consent audit, the empty user `PATCH`, Agent Builder
edge checks), so a pool of one no longer stalls them. A profile rollback keeps the snapshot's
exact `agent.md`, writes its live state before it reports success, and answers
`draft_restore_failed: true` instead of `draft_restored` when the Builder draft could not be
put back.

New building block: `withTransaction` / `transactionRunner` (`kernel/src/platform/transaction.ts`)
with `afterCommit`, `TransactionAbortedError` for a `COMMIT` Postgres turned into a rollback,
`recordAdminAuditInStep`, and `StepTransaction` exported by `@idaria/orchestrator` for package
stores. Stores join through an optional last `tx` argument; the shared pool is not patched. No
migration, no new environment variable.

Review follow-up (same day). Lock order and atomicity: a deadline expiry of a waiting run is one
step that takes the run row first, like cancel and answer, and the cancel that lands while a
driver parks commits its closed awaits with its step record; conductor group membership is judged
and stamped by `clock_timestamp()`; revoking an MCP tool grant locks the server row first;
resolving or deleting an excerpt locks every open pair that names it in one ordered statement; an
agent delete locks the agent and its leads together. Audit `before` values and no-op checks are
read inside the step after the row or key is locked (agent settings and bindings, consultation
switches, grants and readerships, channel bindings, which now audit and clean up the row actually
removed); clearing, replacing or deleting a channel binding ends its room access in the same
transaction. After a commit: a failed MCP reach-policy refresh closes that plugin's tool lists,
is retried, and the grants view carries `mcp_policy_pending: true`; a failed readership refresh
leaves the integration restricted until a read succeeds; the agent registry refreshes the MCP
grant policy before it rebuilds; a confirmed rollback of a consent leaves the public-path
registry alone and re-activates the plugin after taking back TLS trust. Outside the database:
Vault secrets of dropped MCP config fields and the token of a new MCP source are written or
deleted before the step and put back if it fails; manual OAuth client saves and the registration
on Connect share one lock per issuer; a plugin-source token whose Vault write fails is restored;
an uninstall whose registry file cannot be written answers `500 install.registry_write_failed`,
records that it did not complete, and can be repeated; a sandbox whose container Docker no longer
lists is provisioned again; a failed draft import deletes its draft only if the owner has not
changed it; the snapshot page shows a partial rollback; a bulk undo marks its batch only after the
setting changed; the routine expiry sweep pauses a routine only if its deadline is still the one
it read. Rules: new AGT-184, AGT-185, MCP-64, MCP-65, PLG-198; changed AGT-84, AGT-112, AGT-148,
BLD-4, BLD-21, CON-74, MCP-63, MEM-17, PLG-42, PLG-196, PLG-197; ADR 0482 now limits its error
and retry guarantees to failures before the commit.

Second review follow-up. Rule ids: main took AUT-59, CON-42, MCP-51 to 53, PLG-137 to 139 and
AGT-156/157 meanwhile, so this change's rules are AUT-114, CON-74, MCP-63 to 65, PLG-196 to 198 and
AGT-184/185; AUT-36 moved to the sessions part of the auth spec. Behaviour: a webhook secret
rotation whose COMMIT does not confirm is settled through `txid_status` (keys put back on a
rollback, the new secret returned on a commit); a cancel flag left on a parked run is completed by
the await worker, and a deadline expiry reads the run under its lock; registry reloads run one at a
time, and agents built after a failed MCP policy refresh (bounded at 15 s) are rebuilt by the first
reload whose refresh succeeds; a readership read begun before a committed change never publishes
over it, and removing a consultation grant takes the pair lock; an agent's routines pause in the
transaction that disables or deletes it, a disable that raced an enable runs end of service first,
and the identity save compiles against the locked agent row; a roster replacement holds an advisory
lock per chat, agent and source, and a binding removed while its roster is covered leaves no
`bound` rows; a bot that was started but neither stored nor stopped answers `500 bot_left_running`
and is stored by registering the same credentials again; bulk accept of field suggestions commits
batch, decisions and audit rows before it writes the setting, and a single decision re-validates
under the setting's lock (`409 stale_decision` without touching the entry); MCP saves read the
server under its secrets lock, a manual server commits with its headers, Discover locks the server
row first, and a manual OAuth client secret and a replaced plugin-source token are each staged
under their own Vault reference with the old one retired after the commit (source rows gain an
optional `token_ref`, no migration); an uninstall deletes `agent_plugins` on the step's client when
the runtime store is unpublished, and its transactional `plugin.uninstall` row is marked
`completed: false` with completion in a second row; draft `updated_at` is strictly increasing per
write, so a failed import and a snapshot rollback never remove or overwrite a concurrent Builder
save; the routine DELETE answers 204 only after its history purge settled. Rules changed: AGT-110,
AGT-112, AGT-177, AGT-184, AGT-185, AUT-114, CHN-32, CON-74, MCP-63, MCP-64, MCP-65, MEM-17,
MEM-31, PLG-196, PLG-197, PRV-10, PRV-56.
