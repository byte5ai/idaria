# Memory — rules (context memory, turn lifecycle, graph tables, schema migrations, the memory purge, scope grammar, promotion)

<!-- Part 2 of the memory spec; see memory.md for the parts. -->

**Code:** `…/harness-agent-runtime/src/{memoryBinder,membersMemory}.ts`, `…/harness-agent-runtime/src/registry/{scopedMemoryStore,migrator}.ts`,
`packages/harness-knowledge-graph-neon/src/{decayJob,gc,accessTracker,schema,processMemoryStore}.ts`, `src/platform/coreMigrations.ts`,
`src/services/{memoryPurge,memoryPurgeAudit,memoryPromote}.ts`, `src/routes/{memoryPurge,memoryPromote,adminMemoryContexts}.ts`
**Decisions:** [ADR-0116](../adr/0116-context-memory-modes-and-tiers.md) context memory, [ADR-0119](../adr/0119-independent-migration-series-per-subsystem.md) forward-only migrations

## Context memory

<a id="mem-10"></a>**MEM-10** — The memory mode is per agent in `agents.context_memory` (`NOT NULL`): `off` (one agent-wide
stack for every turn), `enforce` (a context turn writes its own tier and reads the agent tier read-only),
`enforce-strict` (no agent tier), `members` (like `enforce-strict`; knowledge belongs to the people present when it was
created). New agents default to `members`; core migration 0122 switched every `standard` agent on `off` to `members`
(recording `context_memory_switched_at`, deleting nothing); other blueprints keep their mode. `MemoryBinder.forOrigin`
derives the axes from the `TurnOrigin`, compiles the scope and builds the stack synchronously through the turn state,
never async-local storage; stacks sit in an LRU of 256 (eviction drops a wrapper, never data). Fail closed: no origin, a
machine scope or an unresolvable one yields exactly `['core', 'private:<slug>:*']`; a malformed `axes` degrades to
that and logs, never throws, never widens. `off` is a routing decision in the binder. Tiers live under
`/memories/contexts/<slug>/<axis>/<ctxKey>/`, never under the agent's tree; keys contain no `:`. From a channel plugin's
axes only `team|channel|user:<key>:*` are accepted; anything else is dropped and logged. `members`: `forAudience` gives
the room's owner set one writable tier and every larger owner set including everyone present a read-only tier
(`/memories/~g-<key>/`); owner lists live in `members-index/`, outside every grant; an unknown room gets no tier at all (`forMembers` with no members);
a binder failure leaves the turn without a memory tool. Transcripts stay shared under `/memories/sessions`; every
context turn (`enforce`, `enforce-strict`, `members`) holds `ro:core-notes` instead of `ro:core` and cannot read them;
`enforce` differs from `enforce-strict` only in the read-only agent tier. Crossing a tier is an administrator act: `promoteMemory`
copies or moves notes between tiers of one agent, never across agents, recorded as an audit JSONL line under
`/memories/core/audit/`, provenance frontmatter and a `[security-audit]` log line.
*Source: ADR 0116; ADR 0261; ADR 0182.*

<a id="mem-11"></a>**MEM-11** — `GET /api/v1/admin/agents/:slug/context-memory` returns `switchedFromOffAt` while set;
any explicit mode write clears it. `PUT …/context-memory` with `mode: 'off'` for an agent whose blueprint keeps memory is
`409 context_memory_shared_required` unless the body carries `shared: true` (checked first); never `off` for an agent
with enabled capability grants (`409 context_memory_required`, read in the step after it took the agent's row), and
`PATCH`/`PUT …/plugins` take that row first and answer the same 409 when they would enable a further grant under a
stored `off`; a blueprint that omits memory (the moderator) stays on `off`. A change is audited `agent.context_memory_change` with a `[security-audit]` line. Accepted by the owner: notes
written under `off` are no longer read after a switch until an administrator returns the agent to `off` or promotes them;
`members` gives a group tier only when the channel reports a complete roster; API clients setting `off` must send
`shared: true`; only turns that carry a `TurnOrigin` are context-bound (web chat, web routines and the public API carry
one; other origin-less turns stay context-free); four modes multiply the test matrix.
*Source: ADR 0261; ADR 0116.*
Tested by: `test/adminAgentsTransaction.test.ts` › PUT context-memory off: a grant enabled after the route could have read the grants refuses the switch · PATCH plugins: enabling a grant on an agent a concurrent request switched to off is refused · PUT plugins: a set that enables a further grant under off is refused, the old set stays · under off a grant that is enabled already can be written again, disabled and removed

## Turn lifecycle

<a id="mem-12"></a>**MEM-12** — Turn lifecycle exists only in the Postgres graph (columns `entry_type`, `tier`
`HOT|WARM|COLD`, `accessed_at`, `access_count`, `decay_score`, `task_status`, `significance`). The decay sweep, pure
SQL, every 60 minutes by default, scores `exp(-0.05 · age_days) · (1 + ln(1 + access_count))` without a cap (an accessed
turn scores above a fresh one's 1.0), age since the last access or creation; HOT→WARM below 0.5 and ≥ 7 idle days,
WARM→COLD below 0.1 and ≥ 30 idle days. COLD is kept but not recalled unless the caller sets `includeCold`. Access tracking is batched: reads
mark, the sweep flushes one `UPDATE` per tick, an accessed COLD turn returns to WARM; the decay job only rotates down. A
`task` turn with `task_status='done'` is hard-deleted 24 hours after its last access. The quota sweep, daily at 04:00 UTC,
keeps per scope at most 50 turns and 500,000 characters, evicting tail-only turns first, then by `type_weight ×
decay_score` (process 2.0, task 1.5, memory 1.0). All thresholds are setup fields of the graph plugin;
`graph_decay_enabled` and `graph_gc_enabled` switch the jobs off; jobs run single-flight; `graphLifecycle@1` backs
`/api/v1/admin/kg-lifecycle/*`. Accepted: turns beyond the quota are deleted (the markdown transcript keeps them);
`getSession` marks every returned turn accessed, so eviction falls back to oldest first; unflushed access counts are lost
on restart; the in-memory graph has no lifecycle; quotas are per scope.
*Source: ADR 0117.*
Tested by: `test/decayJob.test.ts` › does not cap the score: an accessed turn outranks a fresh one in eviction (#2868)

## Graph tables

<a id="mem-13"></a>**MEM-13** — The graph has two generic tables: `graph_nodes` (`external_id`, `type`, `tenant_id`,
`scope`, `properties` JSONB, `embedding`, …; unique per tenant and external id) and `graph_edges` (unique per tenant,
endpoints and type; `ON DELETE CASCADE`). A node type is text validated in `schema.ts`; a new kind adds a validator value
and, where needed, a partial index, never a column or table. Ids are deterministic (`session:<scope>`,
`turn:<scope>:<iso timestamp>`, `<system>:<model>:<external id>`), so ingest is an upsert and a backfill repeatable;
processes have opaque ids instead ([MEM-29](memory-files.md#mem-29)). `tenant_id` defaults to `'default'` from
`graph_tenant_id`; `scope` is the chat; all tenants share the tables. `visibility` (`private|team|public|shared:<x>`,
default `team`); curated memory's owners are `properties->'acl_owners'` (GIN index), owner changes logged in
`memory_acl_audit` (no foreign key). Bulk and structured data go to sidecar tables: `datasets` and `dataset_rows` (rows
are never nodes; exactly one `PluginEntity` node per dataset, written with its rows and their link in one transaction
per table, ADR 0482), `processes` with append-only `process_history`, fact-check,
token-usage, Teams attachment and chat-reference tables in the graph series. Only datasets exist in the
in-memory graph, which is a dev/test backend (no process, fact-check or usage sidecars). A sidecar does its own access checks; the node filter covers only the
linking node. Accepted: the database enforces little about a node's shape; table-wide operations hit all tenants;
non-graph tables exist only where the Postgres graph provider activated.
*Source: ADR 0118; ADR 0295.*

## Schema migrations

<a id="mem-14"></a>**MEM-14** — Schema changes are forward-only SQL files in eight kernel series with their own ledgers:
core `kernel/migrations` (`_core_migrations`), `src/auth/migrations`, `src/conductor/migrations`,
`src/plugins/routines/migrations`, `src/profileStorage/migrations`, `src/profileSnapshots/migrations`, the graph series
`harness-knowledge-graph-neon/src/migrations` (`_graph_migrations`) and `harness-memory-postgres/src/migrations`; a new
table goes into its owner's series. Files are `NNNN_short_description.sql`, plain SQL, never edited after release; the
ledger key is the file name and files apply in lexical order. Every file must be applicable twice: the CI `schema` job
applies all series to `pgvector/pgvector:pg16` and then again, except files marked `-- renames-column:` whose columns a
later migration renamed (applied once); constraints go into guarded `DO` blocks, columns use `IF NOT EXISTS`. Each
migrator applies pending files at boot, each in its own transaction under `pg_advisory_xact_lock(4410,
hashtext(<ledger>))` with a 2 s `lock_timeout`; a timeout with work owed fails the boot. The core series is applied from
`DATABASE_URL` on a short-lived pool before any tool plugin activates. `src/services/graph/migrations` is read by no
migrator and may hold only byte-identical copies of graph files (CI checks). Known exceptions: `memory_purge_audit` is
created by its service; `@idaria/memory-postgres` runs its own migrator. Accepted: no down migrations; eight near-identical
migrators; kernel files carry no checksum.
*Source: ADR 0119.*

## The memory purge

<a id="mem-15"></a>**MEM-15** — The purge axes are `all`, `agent`, `user`, `team`, `channel`; every axis but `all` needs a
selector (`selector_required`). The scratch side runs on the root store; `all` keeps `_rules`, `_brand`, `core`,
`sessions`, `chat-sessions`, `ui-prefs`, while `/memories/contexts` goes; the `user` axis removes every `members` owner
set that includes the user. The graph side deletes `MemorableKnowledge` and the selection's history (`Turn`, `Session`,
`Run`, `AgentInvocation`, `ToolCall`, `Plan`, `PlanStep`, and `Fact`s derived only from deleted turns); agent axis =
scopes `<slug>::…`; user axis as [MEM-26](memory-purge.md#mem-26) resolves it; a group `Session` stays while another
speaker's turns remain. Preview and delete resolve the same plan, re-resolved at delete; the audit keeps planned and
deleted counts. `POST /preview` returns a single-use token bound to axis, selector and re-seed, valid 10 minutes, in
process memory; a `DELETE` without it is `409 preview_required`; the server also requires the typed confirmation (`400
confirmation_mismatch`). Re-seed lifts protection only for entries the seed directory contains and writes them back at
once. Audit first: a `memory_purge_audit` row `started` and a `memory.purge` admin audit row, actor from the session, are
written in one transaction before anything is deleted, else `500 audit_write_failed`; then the counts and `completed` or
`failed`. Without Postgres responses carry `audit_unavailable`; team and channel axes say `kg_not_modelled`. Accepted:
transcripts under `/memories/sessions` and `/memories/chat-sessions` survive every purge (an open point, not an
exemption); a user purge misses turns whose run trace was never ingested; the token lives in one process; the outcome is
only in `memory_purge_audit`.
*Source: ADR 0120; ADR 0186.*

## Origins to memory axes

<a id="mem-40"></a>**MEM-40** — `memoryAxesForOrigin` is a pure mapping from a `TurnOrigin` to the tiers `user`/`channel`
(narrowest first) and `team` (from `container`, or an `org` scope); it decides no enforcement (the scoped store is the
backstop). Only channel types in `CONTEXT_MEMORY_CHANNEL_TYPES` (`teams, telegram, slack, discord, whatsapp, imessage, http,
api`; adding one is a one-line change) get context tiers; no origin, an unlisted type, an `unscoped` or `system` scope or no
resolvable key yields `CONTEXT_FREE_MEMORY_AXES`. Context keys are injective: built from a JSON tuple of the scope parts
through `memoryContextKey(channelType, nativeId)` (`<type>~<id>`, a safe id kept as it is, anything else with a 64-bit
SHA-256 digest of the raw input, never a `:`); a blank identity yields no key.
*Source: ADR 0145; ADR 0162.*

## Scope grammar and model-facing paths

<a id="mem-52"></a>**MEM-52** — `ScopedMemoryStore` tokens `team:<ctxKey>:*`, `channel:<ctxKey>:*`, `user:<ctxKey>:*` match
exactly `/memories/contexts/<slug>/<axis>/<ctxKey>/…` of the store's own agent slug, built only by `contextTierRoot` (a
sibling key sharing a prefix does not match). `/memories/contexts/` is its own top-level tree: `private:<slug>:*` never
reaches it and no context token reaches the agent tree. `ro:<pattern>` grants read, list and exists and is a veto on
writes: a path any `ro:` pattern matches refuses create, write, delete and rename (`MemoryScopeViolation`) even when
another pattern grants it; a rename across the read-only boundary is refused both ways; `ro:ro:<x>` matches nothing.
Every generated `<ctxKey>` (grammar, path, purge selector) comes from `memoryContextKey` (type lowercased): an id matching
`^[a-z0-9_-]{1,64}$` and not shaped like a digest (`-<16 hex>`) passes byte-identical, any other gets stem plus digest,
so the two output spaces are disjoint. Promotion accepts any trimmed key matching `^[a-z0-9_-]{1,64}~[a-z0-9_-]{1,128}$`
(case-insensitive) unchanged, so an accepted key need not name a generated tier. `agents.context_memory` values other
than `enforce`, `enforce-strict`, `members` read as `off`.
*Source: ADR 0116; ADR 0145.*
Tested by: `test/scopedMemoryStore.contexts.test.ts` › context tokens are bound to the store’s own agent slug · ro: refuses every write on the legacy agent tree · rename across the read-only boundary is refused in both directions · nested ro: is not a pattern — soft-deny plus warning; `test/memoryContextKey.test.ts` › does NOT let a digest-shaped id pre-image a hashed context · never emits a `:` — `team:<ctxKey>:*` stays parseable

<a id="mem-53"></a>**MEM-53** — In a context turn the model sees `/memories/…` as the turn's narrowest tier (channel or
user in `enforce`/`enforce-strict`, its `members` tier in `members`). `enforce` adds `/memories/~team/…` (read-write,
only when a team axis exists) and `/memories/~agent/…` (read-only through `ro:`); `enforce-strict` the same without
`~agent`; `members` has neither and adds `/memories/~g-<key>/…` per larger owner set containing everyone present
(read-only, listed under `/memories`); with an unknown audience or an unavailable members index it has no own tier
(reads empty, writes refused) and no `~g-`. A context-free turn's prompt and paths are unchanged.
A `members` owner set's tier is `contexts/<slug>/members/<key>`, `key = membersTierKey(owners)` (SHA-256 of the
canonical, sorted, de-duplicated ids, 32 hex); `members-index/<key>.json` records its owners and an entry whose owners do
not hash to its name, or that is unreadable, is ignored (index cached 30 s). The binding is built once per turn and
passed as a parameter to the tool dispatch, never through `turnContext`.
*Source: ADR 0116; ADR 0261.*
Tested by: `test/membersMemoryIndex.test.ts` › ignores an index entry whose owners do not hash to its name · covers an audience only with sets that include all of it · an unknown room can write nowhere, a known one only to its own tier

## Promotion and the context browser

<a id="mem-54"></a>**MEM-54** — `POST|GET /api/v1/admin/memory/promotions/:slug` (session-gated `requireAuth` plus its
own session check; actor from the session, a body `actor` ignored) copies or moves a file or subtree of one agent from a
`team`, `channel` or `user` tier (any other axis, `members` included, fails the route schema: `400 invalid_request`) to
its `agent` or a `team` tier. Paths that escape the agent (`..`, a `/` in a key, absolute) are refused, never clamped; a
target equal to, inside or containing the source is `400 target_overlaps_source`; a missing source `404
source_not_found`; conflicts are per planned target file: one that exists is `409 target_exists` unless `overwrite`, a
directory there `409 target_is_directory` (an existing target directory alone is no conflict); these fail before any
write. `move` deletes exactly the files it copied, after all
writes landed (files the walk cannot list, such as dotfiles, stay); a failure after some writes is reported as partial.
Audit: one JSONL line in `/memories/core/audit/memory-promotions.jsonl`, `promoted-from`/`-by`/`-at` frontmatter in
promoted markdown (other payloads byte-identical), a `[security-audit]` line; a failed audit write is logged and never
hides an applied promotion. `GET` returns the agent's lines newest first (`?limit`).
*Source: ADR 0116.*
Tested by: `test/memoryPromote.test.ts` › rejects every target that would land outside the requesting agent · refuses a target NESTED inside the source, which move would destroy · a move never destroys a file it did not copy · refuses to overwrite an existing target and writes nothing at all; `test/memoryPromoteRoute.test.ts` › 1. POST without a session → 401, nothing promoted · 4. the audited actor comes from the session — a body `actor` is ignored · 7b. a store failure mid-write is reported as PARTIAL, not as "nothing happened"

<a id="mem-55"></a>**MEM-55** — `/api/v1/admin/memory/contexts` (session-gated, own session check, read-only, no write verb)
reads only `/memories/contexts` through the root store: `GET /list?path=` and `GET /file?path=` (text/plain) refuse a
relative path, `.`/`..` segments, a NUL byte, more than 1,024 characters or a path whose first segments are not
`memories/contexts` (`400`); a missing root lists empty, a missing path inside is `404`. `GET /members?agent=<slug>`
lists the agent's owner sets with owner names from the user cluster (ids when no resolver; `400 invalid_agent`).
*Source: ADR 0116.*
Tested by: `test/adminMemoryContexts.test.ts` › never emits an entry outside the context root · rejects a relative path, a NUL byte and an over-long path · 401s without a session on both verbs · exposes no write verb
