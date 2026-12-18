# Memory — rules (owner-less memory, generated files, backend choice, the user purge, bulk promotion, purge selection and answer)

<!-- Part 4 of the memory spec; see memory.md for the parts. -->

**Code:** `…/harness-agent-runtime-extras/src/{promoteDurableRule,scratchPromotionReaper,bulkPromotion}.ts`,
`src/routes/{memoryOwnerless,memoryPurge,memoryBackend,bulkPromotion}.ts`, `src/services/{memoryPurgeUser,generatedObjects}.ts`,
`…/harness-agent-runtime/src/discretion/bulkPromotionGate.ts`
**Decisions:** [ADR-0190](../adr/0190-memorable-knowledge-promotion-and-merge-lifecycle.md) a person's memory decision stands (retired turns, one promotion path)

## Owner-less memory

<a id="mem-23"></a>**MEM-23** — Memory without an owner follows its source. A rule entry (`MemorableKnowledge` from
`/memories/_rules/`) matches on the exact path in the first line of its rationale (`source-memory-path: <path>`), never a
prefix. `promoteRuleFileToDurable` creates the entry or updates text and embedding when the file changed (without an
embedder the vector is cleared for the backfill). `syncDurableRules` runs at boot and after a purge of axis `all`: one
entry per file under `/memories/_rules/` (README excluded), and the entry of a removed file is deleted; when no rule file
exists at all, nothing is deleted. The sync needs the Postgres graph. Owner-less
entries have their own optional primitives `listOwnerlessMemorableKnowledge` and `deleteOwnerlessMemory`, kernel-only on
the bounded graph service; the delete refuses an entry with an owner (`409 memory.has_owners`) and writes a
`memory_acl_audit` `delete` row in the same transaction; a system delete records the nil uuid as actor. `GET
/api/v1/admin/memory/ownerless` and `DELETE …/ownerless/:id` are session-gated; the delete checks existence and
owners first (`404`/`409` write no row), then writes `admin_audit` `memory.ownerless_delete` and is refused when that
fails (without a database it runs unrecorded). Accepted until the KnowledgeGraph contract can take the step's
transaction (ADR 0482): when the graph delete itself then fails, or the entry gained an owner in between, the audit row
stays. The scratch
promotion reaper never touches plugin storage (`^/memories/private/[^/]+/plugins/`). Accepted: rules change only at
boot or purge; a deleted rule entry whose file still exists returns at the next sync.
*Source: ADR 0185.*

## Generated files

<a id="mem-24"></a>**MEM-24** — Generated files are recorded with person and chat and deleted with them, refcounted.
`generatedObjects@1`: `record(producer, key)` files the key under the current turn's canonical idaria user id and
`sessionScope` (`recordFor` for kernel-stored uploads); `registerDeleter(producer, fn)` names how the producer deletes;
both are bound to the calling plugin's own producer id. Storage is `generated_objects` (one row per key, producer, person,
chat; a missing person or chat stored as `''`), in memory without a database. A chat deletion releases the caller's rows
of that chat (all rows of the chat when the session carries no `idaria_user_id`); the memory purge releases the person's
rows (`user`) or all rows (`all`), counted in the preview; the agent axis releases none. A key left without any row is
deleted through its producer's deleter and only then loses its rows; an inactive producer (logged once per producer and
release) or a failed delete keeps them marked as released (`released_at`) and counts them as pending: the purge answers
`generated_files_pending`, and so does `DELETE /api/chat/sessions/:id` (`warnings: [{ code, params: { count } }]` next to
`ok`, still 200). A released row keeps no key alive and is not listed by `rows`; it is retried when its producer
registers a deleter again, once at boot and every 15 minutes for producers with a deleter (one retry at a time), and dropped with all
released rows of its key once the object is gone; recording the same row again clears the mark. Rows of a key still
referenced elsewhere are dropped without deleting the object. Records written outside a turn and older files have no person; the bucket lifecycle rule is their
expiry and is required. Accepted: untracked older files go only by the lifecycle rule; deleting a dataset does not delete
its exports.
*Source: ADR 0187; ADR 0310; ADR 0408.*

## Backend choice

<a id="mem-25"></a>**MEM-25** — The saved memory-backend choice wins over the environment on every boot: persisted
`memory_backend`, then `MEMORY_BACKEND`, then `DATABASE_URL` (`postgres` if set, else `inmemory`). The bootstrap reads the
saved choice from whichever sibling carries it before removing the other, and writes the same value onto the one it keeps;
the choice is kept verbatim also when the boot falls back to in-memory (Postgres applies again once `DATABASE_URL` is
back); with no saved choice nothing is written. `GET /api/v1/admin/memory/backend` reports `current` (running; `desired`
when no provider is registered) and `desired` (what the next boot applies). Accepted: an administrator who later sets
`MEMORY_BACKEND` must switch in the UI while a choice is saved.
*Source: ADR 0192.*

## The user purge

<a id="mem-26"></a>**MEM-26** — The user purge erases one person. The selector resolves: a uuid with a `User` cluster is the
idaria user id; a uuid that is an account id resolves through the `web:<users.id>` identity; `<kind>~<id>` through the
`<kind>:<id>` identity when the graph knows one, else it stays a context key; the preview names the result
(`user_selector_resolved` with `via` and `idariaUserId`) or warns `user_unknown`. The person is every id: the idaria user
id plus each linked channel identity's `<kind>:<id>` and AAD object id (also matched as a turn's `user_id`), and the
context trees `/memories/contexts/<agent>/user/<kind>~<id>` of every linked identity, listed during planning. Erasing
an owner deletes entries the person owns alone with their excerpts, and removes the person from shared entries (one
`memory_acl_audit` `shrink` row each, the administrator or the nil system actor); deleted, de-owned and excerpt counts are
reported apart. For a resolved person (and an unresolved uuid) it also deletes datasets they own, processes they created
(`processes.created_by_idaria_user_id`, stamped by `write_process` from the turn, never chosen by a plugin; a process
belongs to its first writer, and this is the one exception to append-only `process_history`) and their identity nodes,
after the plugin and other data layers. After every layer it revokes the sessions of the person's `web` accounts
(`session_version` bump; open sessions get `401 auth.revoked`); preview, result and audit report `sessionsRevoked`.
Account deletion stays a separate act (offboarding is purge, then delete). Without a user store the session step returns
0, and the preview then warns `sessions_not_revoked` (also while the kernel's late-bound user store is still unset). Accepted: processes from before migration 0038 have no creator; a person who signs
in again gets a new cluster; transcripts and chat tabs stay; an identity never linked to the cluster needs its own purge;
purging oneself signs oneself out.
*Source: ADR 0186; ADR 0262; ADR 0426.*

## Bulk promotion

<a id="mem-27"></a>**MEM-27** — Bulk promotion asks `mayPromote(candidate)` (`{ turnId, owners?, agentSlug? }`) for every
candidate before any model call; `false` or a throw counts the turn `skipped` and retires it (`reason = discretion`). The
kernel puts the gate on every run, whoever provides the service (`decorateOnProvide('bulkPromotion', …)`); no run option
drops it. The gate reads the label set the turn record persisted and runs the flow check with egress `memory`; readers
are the owners of a member-scoped turn, else unknown; a refusal is audited (`target: bulk-promotion`). One context label
is the turn's own chat and passes into its own tier; with several, the readers must cover every context;
unlabelled turns pass; a failed label lookup retires the turns. `GET /api/v1/admin/bulk-promote/retired` and `POST
…/unretire` (audit `memory.promotion_unretire` first; a failed write refuses; accepted until the service can take the
step's transaction, ADR 0482: a refused or failed unretire after it leaves the row) let an administrator lift a retirement of a turn
whose `user_id` is a person (`409 bulk.unretire_no_person_owner` otherwise) and whose stored reason is `memory_deleted` or
`discretion` (`409 bulk.unretire_reason_not_liftable` for `hygiene`, a missing or any other reason; the kernel checks it,
not only the UI, and removes only the marker it checked in one conditional update; a marker changed in between is read
and judged again, so only a non-liftable one stays); a lifted `discretion` turn passes the gate again on the next run. Accepted: a turn whose own label was never stored but that
read one foreign chat is treated as its own; any administrator can lift a `memory_deleted` retirement; a plugin granted
`bulkPromotion@1` can `replace()` the service without the decorator.
*Source: ADR 0263; ADR 0190.*

## Purge selection and answer

<a id="mem-56"></a>**MEM-56** — `/api/v1/admin/memory/purge` scratch targets: axis `agent` = `/memories/private/<slug>` and
`/memories/contexts/<slug>`; `team`, `channel`, `user` with a context selector = `/memories/contexts/<every agent>/<axis>/<ctxKey>`;
`user` with an idaria user id = the person's `members` tiers and index entries in every agent. A context selector must
be `<channelType>~<id>` (no `~`, or nothing on one side → `400 invalid_selector`); both readings are resolved, the typed
key verbatim and `memoryContextKey` of the raw id, and the union of trees that exist is deleted. KG selection: a `Fact`
goes only when every turn it derives from goes (its `DERIVED_FROM` targets, or without an edge its `sourceTurnId`); a
Fact with one kept source turn stays; the user axis also takes
turns that `BELONGS_TO` the person's user cluster. `DELETE` checks first the confirmation (`DELETE ALL MEMORY` for `all`,
else the selector exactly as typed, never the derived key; `400 confirmation_mismatch`), then a preview token of the same
axis, selector and re-seed (`409 preview_required`), spent before the first await; re-seed applies only with `all`;
actor from the session (`401 auth.required` without).
*Source: ADR 0120; ADR 0116.*
Tested by: `test/memoryPurgeRoute.test.ts` › a selector without a channel type is refused with the explanation in `message` · delete purges the context tree across agents and leaves the KG alone · type-to-confirm guards the TYPED selector, not the derived ctxKey · a delete without a preview is refused · without a session actor the purge is refused · a preview without re-seed does not arm a re-seed delete

<a id="mem-57"></a>**MEM-57** — The preview answers `scratchCount`, `kgCount`, `kgDeownedCount`, `kgExcerptCount`,
`chatHistoryCount`, `datasetCount`, `processCount`, `identityCount`, `generatedFileCount`, `sessionAccountCount`,
`workflowPositionCount`, `workflowMessageCount`, `resolvedUser` (user axis, when it resolved a user; an unknown uuid
still yields `via: 'unresolved'`, or `via: 'idaria_user_id'` when the graph lacks `countUserIdentity`), `pluginData`
(user axis, when it planned a plugin layer, independent of `resolvedUser`), `reseedEntries`, `warnings`,
`previewToken`, `previewExpiresAt`; the delete
answers `scratchDeleted`, `kgDeleted`, `kgDeowned`, `kgExcerptsDeleted`, `chatHistoryDeleted`, `datasetsDeleted`,
`processesDeleted`, `identityDeleted`, `generatedFilesDeleted`, `sessionsRevoked`, `workflowPositionsCleared`,
`workflowMessagesCleared`, `pluginData` on the
same condition with the delete fields of [PLG-113](plugin-platform-purge.md#plg-113), `reseededFiles` (only after a re-seed), `auditId` (only with an audit store), `warnings`. `directSendCount`/`directSendsDeleted` (rows of `admin_direct_sends` reached
through the person's Teams identities and directory entry), `turnUploadCount`/`turnUploadsDeleted` and
`workflowLabelRowCount`/`workflowLabelRowsCleared` appear only
when counted; absent is not zero. Warnings are `{ code, params }` for the UI to translate, among them
`user_layers_unsupported` (naming `processes`, `identity`, `direct_sends`, `turn_uploads`), `workflow_results_skipped`,
`reseed_failed`, `audit_update_failed`. A failing layer records `failed` with the counts of the layers done (only with an audit store whose start record
landed; a failed outcome write is only logged) and answers
`500 memory_purge_failed` (plugin layer: `500 plugin_data_purge_failed`, `409 plugin_data_busy`).
*Source: ADR 0120; ADR 0186; ADR 0420.*
Tested by: `test/memoryPurgeRoute.test.ts` › a failed audit write refuses the purge before anything is deleted · warn with a translatable code that the KG is not modelled
