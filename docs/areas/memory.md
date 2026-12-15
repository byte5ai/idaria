# Memory — rules (graph substrate, protected trees, shared-pool state, access verification, topics, objects)

<!-- Part 1 of the memory spec; the parts are memory.md and the files memory-*.md beside it. Paths are relative to
`kernel/` unless they name another top folder. -->

**Code:** `packages/harness-knowledge-graph-neon`, `packages/harness-knowledge-graph-inmemory`,
`…/harness-agent-runtime/src/registry/{scopedMemoryStore,reloadBus}.ts`, `…/harness-agent-runtime/src/agentMemoryNamespacer.ts`,
`…/harness-agent-runtime-extras/src/topicClustering.ts`, `src/platform/{attachmentStore,filesystemObjectStore}.ts`, `test/memoryAccess/`
**Decisions:** [ADR-0004](../adr/0004-knowledge-graph-as-memory-substrate.md) knowledge graph as memory substrate, [ADR-0034](../adr/0034-no-session-state-behind-a-transaction-pooler.md) no session
state on the shared pool, [ADR-0115](../adr/0115-binary-objects-in-an-optional-s3-compatible-store.md) binary objects in an optional store,
[ADR-0478](../adr/0478-the-code-that-runs-an-agents-turns-is-the-agent-runtime.md) agent runtime in code

## The graph substrate

<a id="mem-1"></a>**MEM-1** — Agent memory is a typed knowledge graph (entities and typed relationships) in Postgres with
`pgvector` embeddings: one store answers similarity search, direct queries and relationship walks. The store is a
capability provider published as `knowledgeGraph@1`, exactly one active; its connection secret is in the vault
(`database_url`, type `secret`; never `DATABASE_URL` from the environment, ADR 0481), and without it
the Postgres provider publishes nothing. When `DATABASE_URL` is unset the in-memory provider
`@idaria/knowledge-graph-inmemory` (no Postgres, no vectors) is selected instead.
*Source: ADR 0004.*

## Protected memory trees

<a id="mem-2"></a>**MEM-2** — `AGENT_UNWRITABLE_PREFIXES` holds exactly `/memories/core/audit/`, `/memories/_rules/`,
`/memories/sessions/`, `/memories/chat-sessions/`: an agent's create, write, delete and rename there are refused
(`MemoryScopeViolation`); reading stays allowed. The check runs on the canonical path (duplicate and trailing slashes
collapsed). `delete` and a rename source are refused when the path contains a protected prefix (such as `/memories` or
`/memories/core`); siblings under `/memories/core/` stay writable. Transcripts are kernel-written (`SessionLogger`,
`ChatSessionStore` write through the unscoped store, labelled when discretion is on), so a `session:*` grant only
reads. Other top-level `_*` trees (such as `_brand`) keep their grant: writable under `core`, read-only under `ro:core`.
*Source: ADR 0033.*

<a id="mem-3"></a>**MEM-3** — The memory namespacer refuses `delete` and `rename` of a bound root (`/memories`; `~team`,
`~agent` in context turns) and anywhere in a plugin's storage tree (`/memories/private/<slug>/plugins/…`), also as
rename target, with or without a shield; the model sees an ordinary `Error: …` result. Only `MEMORY_SEED_DIR` (default
`./seed/memory`), written on the root store at boot and on a re-seed purge, creates rules; `_rules` is read-only for
agents. The durable-rules hook no longer fires from chat (the scoped store refuses the write first); seeded rules reach
the durable tier through `scripts/backfill-durable-rules.ts` and the re-seed purge's rule sync. Accepted by the
maintainers: rules change only by a repo change and a re-seed; rules planted before the fix stay until cleaned up.
*Source: ADR 0033.*

## Shared-pool state

<a id="mem-4"></a>**MEM-4** — On the shared pool only `pg_advisory_xact_lock` and `SET LOCAL`, inside a transaction: no
session-level advisory lock, plain `SET`, `SET ROLE`, temp table, named prepared statement or cursor across
transactions (role switches are `SET LOCAL ROLE` … `RESET ROLE`). Each migrator applies each pending file in its own
transaction with a bounded `lock_timeout`, `pg_advisory_xact_lock(ns, key)` and a re-read of the ledger under the lock;
a steady-state boot takes no lock. Unavoidable session state gets its own direct connection: `ReloadBus` opens a
`pg.Client` for `LISTEN`; the graph's vector operations use `connectForSession(pool)` (session locks only there). The
direct address is `DATABASE_URL_DIRECT`, else a Neon `-pooler` host with `-pooler` removed, else the URL as it is.
Plugin code is expected to follow the same rule; nothing checks it. Accepted: a pooler not recognisable from its address
needs `DATABASE_URL_DIRECT`; pooled behaviour was taken from PgBouncer and Neon documentation.
*Source: ADR 0034.*

<a id="mem-5"></a>**MEM-5** — A notification is only a hint: no listener decides anything from its payload; state is read
from the tables; the payload is not logged (one line per reload with a count). Notifications within 250 ms of a reload
(monotonic clock) are answered by one reload at the end of the interval; the last is never dropped. Execution scopes,
reservations, kill switches and grants use no notification at all and are read at every authorization. Accepted: a
second change within 250 ms reaches other machines up to 250 ms later.
*Source: ADR 0034.*

<a id="mem-59"></a>**MEM-59** — Every role that can log in, a plugin's `idaria_plg_<id>_rt`/`_mig` included, can `NOTIFY`
any channel with any payload; Postgres cannot restrict it. `ReloadBus` is the kernel's only `LISTEN` consumer
(only `chat_message_subscriptions_changed`; the agent registry's bus does not listen and reconciles every 60 s,
[AGT-46](agent-model.md#agt-46)); a new listener uses it, and a payload is at most a key to look
up, never a fact. A forged notification causes a reload and nothing else; the payload's size goes only to the optional
`debug` sink. The Conductor's `conductor_await_resolved` and `conductor_group_changed` have no listener. Accepted: up to
four reloads a second remain possible under a flood.
*Source: ADR 0034.*
Tested by: `test/reloadBusNotifyHint.test.ts` › a forged payload reaches neither the reload nor the log · every payload is the same hint: none, empty, oversized, not text the kernel ever sends; `test/moderatorContractGuards.pg.test.ts` › a forged NOTIFY changes nothing: the listener reads its state from the tables

## Access verification

<a id="mem-6"></a>**MEM-6** — Memory access is verified against one fixed world in `test/memoryAccess/` (two tenants,
three users, two agents, a Teams DM, two rooms with different members, a web chat per user; an item in every store, each
with a unique canary) and a hand-written oracle `expected(viewer, mode, item)`, not derived from the code; every verdict
names its source document, and a row no document decides is tagged `pinned, not decided`. For every viewer and mode the
store's search with a real turn's options must equal the oracle item for item, on both graph backends, re-splitting
batches that hit the read cap. Every viewer runs one real turn per mode (`off`, `enforce`, `enforce-strict`, `members`)
through `buildAgentRuntime`, only the model scripted, touching every entry point (recall, paths, graph queries, a
probe plugin, process tools, and `plugin-service` in all modes and once outside a turn); a forbidden canary reaching the
model or client fails; every entry point has a positive control. The HTTP sweep covers the topics and duplicates routes.
*Source: ADR 0039; ADR 0044; ADR 0045.*

<a id="mem-7"></a>**MEM-7** — Known leaks are `todo` tests naming their issue, listed once in `KNOWN_LEAKS`; they report
every run and do not block CI; the same sighting elsewhere fails; a fix removes the entry. A test PR records a leak and
fixes nothing; the oracle is updated with every access-rule change. Accepted: admin (`/api/admin`, `/api/v1/admin`) and `/api/dev/*` routes,
skill-bound tools and the purge preview and promote routes are not swept.
*Source: ADR 0039.*

## Topics

<a id="mem-8"></a>**MEM-8** — A topic's name, description and member count are content of every member: a viewer sees a
topic only when `acl_owners` contains them for every current member and it has a member; otherwise `list` omits it and
`getWithMembers` returns `null` (HTTP `404 topics.not_found`, as unknown). A topic whose live member count differs from
its stored one is hidden from everyone until the next re-cluster. `recluster` clusters each exact owner set on its own,
with one Privacy Shield run per set; ownerless entries get no topic. It names every cluster first and only then deletes
the old topics and creates the new ones, so no model call runs between the writes (ADR 0482); the contract has no
single replace call, so the delete and the creates are separate graph transactions. `list(viewer)` requires the viewer; `GET
/api/v1/admin/topics` passes the session user (`401 auth.required` without); the detail route reads through
`getMemorableKnowledge(id, viewer)` and must agree with `list` for every viewer. `GET /api/dev/graph/topics` takes no
viewer; `POST /api/v1/admin/topics/recluster` is open to every signed-in account. Accepted: different owner sets never
share a topic; one query per topic; deleting a memory entry hides its topic until a re-cluster; old mixed topics stay hidden by
the read gate.
*Source: ADR 0045.*

## Binary objects

<a id="mem-9"></a>**MEM-9** — Binary objects live in one optional S3-compatible store; Postgres keeps only the key and
metadata (`storage_key` columns), never the bytes. The contract (`TigrisStore`, published as service `tigrisStore`) is
`exists`, `put`, `getStream`, an optional `delete` and a read-only optional `keyPrefix`; there is no list. At boot: S3
when `BUCKET_NAME`, `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are all set (path-style),
else a local directory when `ATTACHMENT_STORE_DIR` is set, else none; `/health` reports the backend. No store is
supported: the service is not published and attachment reads answer that storage is unavailable (`503
chat_upload.store_unavailable` for uploads). One bucket, one 90-day lifecycle rule (`scripts/setup-tigris-lifecycle.ts`,
the same rule in the compose overlay); consumers separate by key prefix (`TEAMS_ATTACHMENT_KEY_PREFIX`, default
`teams-attachments`; plugins `plugins/<id>/`), and some delete their own objects (web-chat uploads, plugin-data purge).
The filesystem fallback stores an object under the SHA-256 of its key, temp file then rename, owner-only. Accepted: rows
outlive objects after 90 days; objects not deleted by their consumer go only at expiry, and the memory purge does not
touch the bucket; the filesystem fallback has no expiry and is not shared between instances.
*Source: ADR 0115; ADR 0425; ADR 0446.*

<a id="mem-58"></a>**MEM-58** — The filesystem object store (`filesystemObjectStore.ts`) never puts a key into a path: an
object lives under the SHA-256 hex of its key, so no key, traversal-shaped or not, leaves the directory (the directory and
its entries are trusted: a symlinked digest-prefix directory redirects writes); an empty or oversized key reads as missing
and is refused on write; an unknown key answers as the S3 store does. Missing directories are created `0700` (existing
ones keep their mode), objects written `0600` through a temp file and rename; a failed write removes its temp file, but a
process stopped between write and rename leaves it until manual cleanup. S3 wins when all four S3 values are set; an
`ATTACHMENT_STORE_DIR` that fails the boot check (create, then `access` for read and write permission; no test write, so
a full disk passes) degrades to no store with
the reason in the boot log, never a failed boot (one that passes but cannot be traversed is selected and uploads fail). `/health` `attachments.store` is `s3`, `filesystem` or `none` and names nothing that locates the store.
*Source: ADR 0115.*
Tested by: `test/filesystemObjectStore.test.ts` › writes every key, however it is spelled, inside the store directory · cannot read a file outside the store through a traversal key · keeps the directory and every object owner-only; `test/attachmentStore.test.ts` › keeps S3 when all four S3 values are set, even with ATTACHMENT_STORE_DIR · degrades to no store, with the reason, when the directory is unusable · reports which store is live, and nothing that locates it

## Code names

<a id="mem-42"></a>**MEM-42** — An agent's private memory tree is `/memories/private/<slug>/…`, its scope
`private:<slug>:*` (`AgentMemoryNamespacer`); the former tree `/memories/orchestrators/<slug>` is not read. Core
migration `0162_agent_runtime_names.sql` moves `memory_files.virtual_path` and, with it,
`discretion_labels.subject_id` of `memory_file` labels (a label is keyed by its file's path; a label left behind
would leave the moved file unlabelled). It is a no-op without the memory table, never overwrites a file that
already exists under the new path (it stops and names it), and is idempotent. Not rewritten: `turn_receipts`,
`audit_checkpoints`, `audit_stream_heads`. Accepted: no rollback (an older kernel does not read the new tree; the
way back is the statement in the migration header or the snapshot); a file-based memory store is not migrated.
Tested by: `test/agentRuntimeRenameMigration.pg.test.ts` › is a no-op on an instance without the memory store table · moves files and their labels, keeps everything else, and is idempotent · never overwrites a file that already exists under the new path
*Source: ADR 0478.*
