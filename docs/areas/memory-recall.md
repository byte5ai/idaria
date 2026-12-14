# Memory — rules (recall boundary, web and API modes, scope keys, knowledge lifecycle, tail-only turns, other holdings)

<!-- Part 6 of the memory spec; see memory.md for the parts. -->

**Code:** `packages/harness-knowledge-graph-neon/src/neonKnowledgeGraph.ts`, `…/harness-agent-runtime/src/{graphNodeAccess,knowledgeGraphTool,turnAudience,sessionLogger}.ts`,
`…/harness-agent-runtime/src/tools/processMemoryTool.ts`, `…/harness-agent-runtime-extras/src/{contextRetriever,promotion,bulkPromotion,mergeCandidateDetector,inconsistencyDetector}.ts`,
`packages/harness-knowledge-graph-neon/src/gateReevaluation.ts`

## The recall boundary

<a id="mem-34"></a>**MEM-34** — In every context-memory mode a turn sees its own agent's memory plus memory entries other agents
shared (`team` or `public`; no visibility counts as `team`), and only what the people reading may see: a private or
`shared:<x>` memory entry never reaches a turn read by a non-owner, nor a context-bound `enforce-strict` turn; a restricted room
passes `sharedOnly` on every curated-memory leg, the durable one included. In `user` mode (`off`, `enforce`) session reads
of the turn's own chat return it in full, elsewhere only turns the turn's user sent; turn search and semantic
search stay limited to the user's turns. The graph tool and plugin search read through the boundary; sessions through
`getSession(scope, { userId })`. `graphNodeAccess.ts` makes one admit decision per node kind (turns and sessions through
the session read, tail-only and, under a shield, unprotected turns kept out of other chats; memorable knowledge by
mode; entities global only in `off` and `enforce`; plans only the own agent's in `off` and `enforce`; a fact only if every
source turn is visible; a `User` node only the viewer's; ownerless nodes dropped); `getNeighbors` inside a turn and the
`kg_graph`/`kg_insert` walk go through it, starting from the turn's own recall hits. Process tools read only this agent's
processes, none in a context-bound `enforce-strict` or `members` turn, a process the turn may not read answers as
missing; in a turn without a user (a `nothing` boundary) they still return this agent's processes, and with no
boundary set they return none; `edit_process` changes only a process the turn may read;
`write_process` stores only in this agent's scopes, nothing in a context-bound turn or without a boundary; agent and
creator come from `kernelTurnIdentity()`. Plans are `Plan`/`PlanStep` nodes; processes are stored by the graph provider.
Accepted: web chat sessions without an owner remain a residual.
*Source: ADR 0040; ADR 0044; ADR 0409 (item 3); ADR 0076.*

## Web accounts and API keys

<a id="mem-35"></a>**MEM-35** — A web chat or web routine turn (origin `http`, `personal` scope of the session's idaria user
id) and a public API turn (origin `api`, `personal` scope `key:<keyId>`) get context memory like a channel turn:
`enforce` and `enforce-strict` give each account and each key its own `user` tier; `members` gives a one-person audience
(web: the session's canonical id itself; API key: resolved through the `api` channel identity). The `[security-audit]`
line of `effectiveMemoryScope` names the mode that is set. Accepted: web and API turns on `enforce-strict` or `members`
agents no longer read notes in the agent tree written before (on `enforce` they stay readable); `off` agents share one
tree across accounts and keys; agents created before migration 0099 stay `off` until switched.
*Source: ADR 0182.*

## Graph scope keys

<a id="mem-36"></a>**MEM-36** — The graph partition key of a scope is `sanitizeScope` by default (lossy: runs outside
`[a-zA-Z0-9_-]` become `-`, trimmed, cut at 80 characters, lower-cased); `scopeGraphKey` (a safe scope kept as it is,
every other one gaining a 16-hex SHA-256 digest of the raw string, as does a scope shaped like a digest key or literally
`unscoped`) is used only when `IDARIA_INJECTIVE_SCOPE_KEYS=1`; switching orphans every lossy partition, so flipping the
default is a migration. `formatSessionScope` is not injective across kinds, so every store that persists a scope keeps the
kind beside it (attachment bindings store `scope_kind` and `scope_ref` apart). The flag is documented in `.env.example`.
Accepted: with the default key `teams::c1`, `teams:c1` and `teams-c1` share one partition, as do scopes differing only
in case or beyond 80 characters.
*Source: ADR 0162.*

## Memorable-knowledge lifecycle

<a id="mem-37"></a>**MEM-37** — Every deletion of memorable knowledge (a `/memories` delete, a chat discard, a resolved
contradiction or duplicate pair, an auto-merge) sets `promotionRetired = { at, reason: 'memory_deleted' }` on every
`DERIVED_FROM` turn in the same transaction; live and bulk promotion skip retired turns; a manual save stays possible;
bulk promotion also retires `no_person_owner`, `hygiene` and `discretion` turns ([MEM-27](memory-purge.md#mem-27)). Only
people own memorable knowledge: a turn whose user or owners are not idaria user ids (such as `key:<keyId>`) is not
promoted and is left out of bulk candidates. Bulk promotion uses the live inputs (excerpts masked through the stored-text
privacy scope, `origin_agent` from the turn's scope, the turn's member owners); a skipped turn counts `skipped`, never
`failed`. Auto-merge (`kg_auto_merge_enabled`, default on; `KG_AUTO_MERGE_ENABLED` only when the config lacks the field;
off = flag only) flags pairs from cosine 0.90 and resolves only at ≥ `kg_auto_merge_threshold` (default 0.98) with the same
kind, summary and rationale after dropping case, whitespace and punctuation; it retires only a machine-made, uncorrected
entry (a hand-saved, corrected or `manuallyAuthored` entry always wins, a pair of two such stays open; of two machine-made
copies the older wins); its `systemActor` changes only the audit. Deleting an entry dismisses its open contradiction and
merge pairs (`closed_reason: 'memory_deleted'`); a resolution keeping a missing side is `409 …keeper_missing` before any
delete. A resolution (contradiction, duplicate, excerpt duplicate) locks its pair, deletes the losing side with its ACL
audit row and closes the pair in one graph transaction (ADR 0482), locking the entries before the pair as a direct deletion does; a pair closed meanwhile is `already_resolved`. Deleting an excerpt first locks every open excerpt pair naming it (a resolution: its own pair with them) in `external_id` order, so resolutions of overlapping pairs serialize instead of deadlocking. The contradiction judge gets 500 output tokens; a lost verdict leaves the entry unchecked and counted, never-tried
entries go first, and after 3 lost passes it is marked `verdict_lost`. Accepted: paraphrased auto-saved duplicates below
0.98 wait for an administrator.
*Source: ADR 0190; ADR 0263.*

## Tail-only turns

<a id="mem-38"></a>**MEM-38** — A turn written `tailOnly` (the automatic memory switch off,
[PRV-28](privacy-tools.md#prv-28)) gets no embedding and no entity anchors, is left out of cross-session recall
(`searchTurns`, `searchTurnsByEmbedding`, `findEntityCapturedTurns`) and is never picked by live or bulk promotion; every
graph backend must honour it: the Neon and in-memory backends anchor none of a tail-only ingest's `entityRefs`, whatever
the caller passed (`TurnIngest.tailOnly` is a MUST in the plugin API). A session summary over tail-only turns is written
tail-only; `query_knowledge_graph` leaves tail-only turns out when it reads another chat (`session_summary`,
`list_sessions`, `stats`), the own chat reads in full. Bulk promotion is not gated by the current switch (an
explicit administrator act; it skips `tailOnly` turns, and turns written while on stay eligible). Outside the switch: the
`/memories/sessions` transcript (a tail-only row is still written), save-as-memory and manual saves, the agent's `memory`
tool, plugins writing through their bounded services. Migration 0145 adds `agents.auto_memory` idempotently.
*Source: ADR 0428.*
Tested by: `test/neonTailOnlyPredicates.test.ts` › ingestTurn anchors no entity for a tail-only Turn, whatever refs it carries (#2876); `test/contextTailIndependence.test.ts` › the in-memory backend itself anchors no entity for a tail-only ingest (#2876)

## Other holdings

<a id="mem-39"></a>**MEM-39** — Turn records: what colleagues contributed to a turn is kept as
`TurnIngest.colleagueContributions` (`{ speaker, text? }`) on the turn node's properties, written only when set; it is not
in `assistantAnswer`, so not in the embedding, full-text index, fact extraction, briefing, transcript or web chat mirror;
only the kernel's context tail of the same chat reads it back, and bounded plugin reads return a turn without it;
the capture filter strips `<private>` blocks from it. Accepted: the administrator's dev graph routes return turn nodes whole.
Identity links in the graph: `linkChannelIdentity` (kernel-only, both backends) moves the `ChannelIdentity` to the
account's user cluster (that of `web:<users.id>`, with the AAD object id for an Entra account; for a directory person the
cluster of their Teams identity) and stores `linkedUserId` or `linkedDirectoryPersonId`, `linkedBy`, `linkedAt`; unlink
gives a fresh one-to-one cluster (`not_linked` without a link); nothing the identity wrote moves; the user purge removes
linked identities with the cluster. Memory entries, chats and datasets belong to the user cluster; a directory person is an
attribute of the cluster holding their Teams identity, never an owner. Embedding gate: every read of the gate's approved
client, verdict or epoch first checks the registry still publishes that client; if not it withdraws in one synchronous
block (no client, new epoch, writes off, backfill stood down) and re-evaluates; an embed failing after the epoch moved
stops the batch without counting an attempt (an in-flight embed may count one). Core migrations: 0148 adds the upload
binding columns (sender, carrying message and reply id, released mark, first plugin read, upload id, turn key, file name,
media type, size, object-deleted time) to `attachment_scope_bindings` and creates `turn_upload_audit`; 0149 creates
`plugin_person_data_declarations` (PK `(plugin_id, target_kind, target)`, `target_kind` `table` | `memory_path`, target
1–256 characters); 0143 adds `agents.upload_ingest` and `attachment_scope_bindings.withheld_from_models`. The Odoo
plugin keeps references at most in agent memory (Odoo id, title, next step), no contact data; nothing in the kernel
enforces it beyond the automatic memory switch. `discretion` is a bundled-only service, so a plugin that is not bundled
can neither resolve the label store nor publish or wrap it; `@idaria/fast-path` loads its answer cache and learned plans in
`activate`, so the first triage turn after a restart is not labelled with every room's labels.
*Source: ADR 0390 (item 2); ADR 0280; ADR 0300; ADR 0194 (item 2); ADR 0415; ADR 0426; ADR 0433; ADR 0421 (rule 8); ADR 0436.*
