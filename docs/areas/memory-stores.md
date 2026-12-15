# Memory — rules (embedding model gate, profile storage, the scratch store, storage providers, ownership of memory entries)

<!-- Part 3 of the memory spec; see memory.md for the parts. -->

**Code:** `packages/harness-knowledge-graph-neon/src/{embeddingModelGate,staleVectorClear,vectorColumnMigration,embeddingBackfill}.ts`,
`src/profileStorage`, `src/profileSnapshots`, `packages/harness-memory`, `packages/harness-memory-postgres`,
`src/plugins/bootstrap.ts`, `src/routes/{memory,adminChats}.ts`, `…/harness-agent-runtime/src/{sessionLogger,chatSessionStore}.ts`,
`packages/harness-knowledge-graph-neon/src/scramOnlyClient.ts`

## Embedding model gate

<a id="mem-16"></a>**MEM-16** — One embedding model per vector space: `graph_embedding_model` holds one row per tenant
(`model_id`, `dimensions`, `clear_pending`). The gate runs at activation and checks first the declared width of every
governed vector column (from the catalog) and then the recorded model: width ≠ provider dimensions is
`blocked/column-width-mismatch`; a matching column without record adopts the active model; same dimensions, other model
clears all governed vectors (`clear_pending`) for the backfill to re-embed; an unexpected registry row is
`registry-conflict`, blocked. Blocked means full-text only and visible on `/health` and the administration page; nothing is
deleted. No vector writes while a clear is owed; the clear runs in bounded batches, resumed by the backfill and later
activations. Read, decide and flip are one transaction under `pg_advisory_xact_lock` with compare-and-set; the clear and
the column rebuild hold session locks (namespaces 4401, 4400) on a direct connection. A switch is refused while the row is
younger than 10 minutes and vectors exist. A column rebuild never happens at startup: `auto_migrate_vector_columns`
(default `true`) only permits it on an administrator action (a provider switch with "Discard vectors", or "Reactivate provider"
when every affected column is empty, checked table-wide under a table lock); `false` forbids both. The backfill re-embeds
NULL rows every 5 minutes, 20 rows, 5 attempts per row, as a model-gateway maintenance run. A provider without model
metadata cannot be compared, but an owed clear is honoured; the in-memory graph has no embeddings and no gate. Accepted:
a provider switch discards every stored embedding for all tenants; semantic recall is partial until the backfill catches
up; the cooldown makes a mixed rolling deploy loud, not correct.
*Source: ADR 0121.*

## Profile storage

<a id="mem-17"></a>**MEM-17** — Profile state is bytes in Postgres, in its own series: `profile_agent_md` and
`profile_knowledge_file` (`content BYTEA`, `sha256`, `size_bytes`, `updated_by`; flat file names; plugin pins stay in the
installed registry); bundles at most 50 MB; one transaction covers metadata and bytes. Snapshots (`profile_snapshot`,
`profile_snapshot_asset`, own series) are written atomically by `createSnapshot` through the bundle zipper, immutable
(only `is_deploy_ready`, `deploy_ready_at`, `deploy_ready_by` change) and content-addressed (`UNIQUE (profile_id,
bundle_hash)`; the same state returns the existing snapshot). Drift is append-only in `profile_health_score`: a worker
daily at 03:00 process-local time (the cron has no time zone; UTC in the shipped images) and on demand compares each
profile's deploy-ready snapshot with live state and stores a drift score between 0 and 1 (`1 − health`; 0 = no drift, as
`createSnapshot` writes for a new snapshot), the 0–100 health score and the diverged assets; the API reports health. A
profile without a deploy-ready snapshot is skipped and one failure does not stop the others. The subsystem needs Postgres (both series run on
the graph pool). Accepted: up to 50 MB per snapshot with no retention; one health row per profile per day;
`is_deploy_ready` is a boolean. Each administrator change is one step with its audit row ([AUT-114](auth-api.md#aut-114)):
`profile_snapshot.create` commits inside the snapshot's transaction (an existing snapshot writes none), mark-deploy-ready
with its flag, and a rollback's `agent.md` writes, knowledge writes and deletes with `profile_snapshot.rollback`; a
Builder draft's spec and slots (their own store) are written only after that commit, without the draft's `agent.md`
mirror (the snapshot's bytes stay); a draft that is gone, cannot be written or was written since the rollback read it (that write is kept) answers
`draft_restore_failed: true` and the rollback stands; the snapshot page then shows a partial-rollback warning instead of "Rolled back". A bundle import writes `agent.md`, the knowledge files and its `profile.bundle_import` row (hashes and file names,
after the divergence refusal) as one step, its draft without the mirror; a draft it created is removed again when that step fails, unless its owner changed it in Builder meanwhile
(the removal matches the draft's `updated_at` as the import wrote it; every draft write moves `updated_at` strictly
forward, also within one millisecond).
*Source: ADR 0122; ADR 0482.*
Tested by: `test/profilesSnapshotsRouter.test.ts` › rollback: a failing audit row answers 500, the live state and the draft stay as they were · rollback of a draft keeps the snapshot's agent.md: the draft write does not mirror a rendering over it · rollback: a draft deleted meanwhile is reported as not restored, and no rebuild is scheduled
Tested by: `test/adminStepTransactions.pg.test.ts` › a snapshot whose audit row fails is not stored; one whose row succeeds stores both
Tested by: `test/profilesSnapshotsRouter.test.ts` › warns when the live files were restored but the draft was not
Tested by: `test/profilesImportRoute.test.ts` › a draft import whose file step fails keeps a draft its owner changed meanwhile · a draft import whose file step fails keeps a draft its owner changed within the same millisecond · a draft import whose file step fails removes its untouched draft when the clock stands still · a profile import writes one profile.bundle_import row with its step; a refused one writes none · a profile import whose audit row cannot be written replaces nothing · a draft import writes one profile.bundle_import row; without it no draft stays
Tested by: `test/profilesSnapshotsRouter.test.ts` › rollback: a draft saved in Builder meanwhile keeps that save and is reported as not restored

## The scratch store

<a id="mem-18"></a>**MEM-18** — Scratch memory is a virtual `/memories` file tree behind the port `MemoryStore`: `list`,
`fileExists`, `directoryExists`, `readFile`, `createFile`, `writeFile`, `delete`, `rename` and the optional `appendFile`;
text only; every path starts with `/memories`. Directories are implicit; `list` walks two levels. The Postgres store is
one table `memory_files` (`virtual_path` primary key, `text_pattern_ops` prefix index). Layout:
`/memories/private/<slug>/…` an agent's private tree (plugin storage under `…/plugins/<pluginId>/`), the
`agents` private tree, `/memories/contexts/<slug>/<axis>/<ctxKey>/…` context tiers, `/memories/core`, `_rules`,
`_brand` shared, `/memories/sessions/<scope>/YYYY-MM-DD.md` transcripts, `/memories/chat-sessions/<id>.json` web chat
tabs, `/memories/ui-prefs` per-user settings. The model never sees the physical tree: a namespacer maps `/memories` to
the agent's root, and `ScopedMemoryStore` filters by grant: `list` and `*Exists` hide what is out of scope, `readFile`
out of scope throws `MemoryScopeViolation`, writes throw. Administrator code (purge,
promote) runs on the root store through the port, so it works on both backends.
*Source: ADR 0123; ADR 0322.*

<a id="mem-19"></a>**MEM-19** — Transcripts are kernel-written in a parseable format: `SessionLogger` appends each finished
turn as markdown, then calls `knowledgeGraph.ingestTurn`; a failed write suppresses the ingest, a failed ingest does not
undo the transcript; `sessionTranscriptParser.ts` reads the same format for the graph backfill, so a renderer change is
mirrored in the parser; the heading carries milliseconds because turn ids derive from it. `MemorySeeder` copies
`MEMORY_SEED_DIR` into the root store at activation: `missing` (default) creates absent files, `overwrite` pins the repo
version, `skip` does nothing. Accepted: no structure below the file (no per-note owner, no content index); parser and
renderer are coupled by convention, a mismatch skips turns silently; `missing` never updates an existing rule (only
`overwrite` or a re-seed purge does).
*Source: ADR 0123.*

## Storage providers

<a id="mem-20"></a>**MEM-20** — Storage capabilities ship as two sibling providers each: `knowledgeGraph@1` by
`@idaria/knowledge-graph-neon` and `@idaria/knowledge-graph-inmemory`; `memoryStore@1` by `@idaria/memory-postgres` and
`@idaria/memory` (process RAM); there is no filesystem memory store. Both siblings declare the same `provides:` and a
second registration throws. Bootstrap is the only automatic installer: the graph is Neon when `DATABASE_URL` is set, else
in-memory, and once installed never flips automatically (switching is an administrator act); memory resolves the persisted
`memory_backend`, then `MEMORY_BACKEND`, then `DATABASE_URL`, removes the other sibling, carries the saved choice over,
and falls back to in-memory when Postgres is chosen without `DATABASE_URL`; memory re-resolves on every boot, the graph
does not. The Neon plugin opens the one pool and publishes it as `graphPool@1`; the Postgres memory store requires it and
never opens or ends a pool. The in-memory siblings implement the full interface with no embeddings and no persistence;
`graphPool@1`, `graphLifecycle@1`, `agentPriorities@1`, `processMemory@1` come from the Neon plugin alone; the conformance
and access contracts run on both backends. A Neon plugin without `database_url` publishes nothing. Accepted: every
interface change is made twice; in-memory stores lose everything on restart without telling the user; a failed graph
activation takes Postgres scratch memory with it.
*Source: ADR 0124; ADR 0192.*

## Ownership of memory entries

<a id="mem-21"></a>**MEM-21** — A new memory entry belongs to its saver: on `POST /api/v1/memory` owner and involved user are the
saver; `aclOwners` or `involvedIdariaUserIds` naming anyone else are `400 memory.foreign_owner`. `derivedFromTurnIds` keeps
only turns whose recorded user is the saver; others are dropped, counted in `droppedSourceTurns` and logged. Sharing goes
only through add-owner, to real users: `addOwner` refuses a user without a user-cluster node (`400 memory.unknown_user`)
and writes the `INVOLVED` edge in the same step; `removeOwner` drops it; both backends. Kernel paths (promotion, the save
tool) set owners from the turn. A memory entry is private unless shared on purpose: both backends store `private` when
`visibility` is omitted, and only callers sharing on purpose pass `team` or `public` (today durable rules); save-as-memory
writes `private` and stamps `originAgent` when the source turns have exactly one agent; graph migration 0037 made every
`team` or empty row private except durable rules and owner-less rows. Recall's team branch (`kg_recall_team_visibility`,
default on) admits `team` and `public` rows. Accepted by the owner: shared entries need create then add-owner; a memory entry
without one source agent is recalled by every agent of its owner; owner-less `team` rows from the old reaper stay shared
tenant-wide; a hand-set `team` row became private.
*Source: ADR 0181; ADR 0183.*

<a id="mem-22"></a>**MEM-22** — `POST /api/v1/admin/chats/assign-orphans` (`{ userId, dryRun? }`, session-gated) gives
owner-less legacy web chats to one account: it stamps the account's `providerUserId` (the session `sub`) on chats
without `ownerUserId`, each under its session lock; unreadable files are counted (`unreadable`) and left; an owned chat
never moves, so a second run changes nothing. A dry run answers `{ wouldAssign, unreadable, dryRun: true }`. Unknown
account `404 chats.unknown_user`, not active `409 chats.user_not_active`. Audit first: a real run writes `admin_audit`
`chat.assign_orphans`, target `user:<users.id>`, actor from the session, `after: { owner, count }` (the account id and the
dry-run count), and changes nothing when the write fails (`500 chats.audit_failed`) or no audit log is wired (`503
chats.audit_unavailable`). Accepted by the owner: all orphans go to one account.
*Source: ADR 0184.*

<a id="mem-41"></a>**MEM-41** — With `IDARIA_DB_REQUIRE_SCRAM=1` (an operator option; the dropped desktop app set it) every Postgres connection the
kernel opens authenticates with SCRAM-SHA-256 or fails: the core pools, migrations, the knowledge-graph pool and
blueprint plugin pools use `scramOnlyPoolOptions()` (`ScramOnlyClient`, refusal code `IDARIA_SCRAM_REQUIRED`, bounded
connect timeout); a reload bus' own LISTEN session (`listenConnectionString`) gets its client from the kernel's
`createListenClient` factory, `ScramOnlyClient` under the requirement.
*Source: ADR 0153.*

<a id="mem-60"></a>**MEM-60** — `ScramOnlyClient` (`IDARIA_DB_REQUIRE_SCRAM` `1` or `true`) refuses, with
`IDARIA_SCRAM_REQUIRED` and before any password or query is written, a cleartext or MD5 request, a SASL offer without
SCRAM-SHA-256, a switch to cleartext after SCRAM began, and an AuthenticationOk or ReadyForQuery not preceded by a SCRAM
exchange pg verified; the socket is destroyed, and the pool stays usable for the next attempt. A connection is handed out
only after the server's final SCRAM signature matched; a handshake that does not finish gives up after 10 s in
the pools and `LISTEN` clients the kernel builds (a directly constructed `ScramOnlyClient` has no timer unless given one). Directly
connected clients are refused the same way. Without the variable pg's own client is used.
*Source: ADR 0153.*
Tested by: `test/scramOnlyClient.test.ts` › when the server asks for the password in cleartext · when the server asks for an MD5 hash · when the server offers SASL without SCRAM-SHA-256 · a pool that was refused stays usable for the next connection attempt · gives up after 10 s, so a server that never finishes the handshake holds no pool slot · connects when the server completes SCRAM, i.e. proves it holds the verifier
