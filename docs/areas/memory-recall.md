# Memory — rules (recall boundary, web and API modes, scope keys, knowledge lifecycle, tail-only turns, other holdings)

<!-- Part 6 of the memory spec; see memory.md for the parts. -->

**Code:** `packages/harness-knowledge-graph-neon/src/neonKnowledgeGraph.ts`, `…/harness-agent-runtime/src/{graphNodeAccess,knowledgeGraphTool,turnAudience,sessionLogger}.ts`,
`…/harness-agent-runtime/src/tools/processMemoryTool.ts`, `…/harness-agent-runtime-extras/src/{contextRetriever,promotion,bulkPromotion,mergeCandidateDetector,inconsistencyDetector}.ts`,
`packages/harness-knowledge-graph-neon/src/gateReevaluation.ts`, `src/routes/memory.ts`, `…/harness-agent-runtime-extras/src/graphBackfill.ts`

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

<a id="mem-61"></a>**MEM-61** — A recalled turn (session tail, related turns, entity turns, the session briefing's resume
tail and open tasks, and the turns the briefing's summary is written from) and every time in a `query_knowledge_graph`
result (a turn's `time`, a session's `firstAt`/`lastAt`, an entity's `lastMentionedAt`) show the stored UTC time
converted to the recalling turn's clock zone and name it:
`- [2026-12-11 09:28 (Europe/Berlin)]`. The zone is the one the date header uses (the speaker's, else the instance zone,
[TRN-28](turn-pipeline-origin.md#trn-28)); a caller that passes none, or an invalid one, gets the time as `… (UTC)`. A
value that is not a readable instant is shown unchanged. The stored time and the turn id derived from it (the
`[ref:…]` source) stay UTC; the graph tool orders by the stored value and converts only its output.
*Source: ADR 0350.*
Tested by: `test/knowledgeGraphTool.test.ts` › names every turn time in the turn zone, never as bare UTC; `test/contextAssembler.test.ts` › names each recalled turn time in the turn zone, never as bare UTC · labels the time as UTC when the turn has no zone or an invalid one; `test/sessionBriefing.test.ts` › names resume turn times in the requested zone, not as bare UTC · hands the requested zone to the summariser it regenerates the briefing with; `test/sessionSummaryGenerator.test.ts` › gives the summariser each turn time in the requested zone, never as bare UTC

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
off = flag only, from cosine 0.95) flags pairs from cosine `min(0.90, kg_auto_merge_threshold)` and resolves only at
≥ `kg_auto_merge_threshold` (default 0.98) with the same kind, summary and rationale joined into one text, lowercased,
each run of punctuation and whitespace one space (`a-b` ≠ `ab`; a word moved between fields still matches); it retires only a machine-made, uncorrected entry (a hand-saved, corrected or `manuallyAuthored` entry
always wins, a pair of two such stays open; of two machine-made copies the older wins); its `systemActor` changes only the audit. Deleting an entry dismisses its open contradiction and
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

## Graph tool views

<a id="mem-46"></a>**MEM-46** — `query_knowledge_graph` is answered in `dispatchToolInner` before any registered handler,
under one view (`KnowledgeGraphToolView`); no turn reaches the whole tenant graph. A context-bound turn of an
`enforce-strict` agent (`isolation.kind = 'chat'`) sees only its own graph scope `<agent>::<scope>` by exact equality in
every query (`stats`, `list_sessions`, `find_entity`, `session_summary`, searches); another chat's `session_summary`
answers as missing; no `sessionScope` → nothing, and recall (`retrievePriorContext`, `restrictToScope`) is limited the
same way. A `members` turn sees this agent's turns whose owners include everyone present; unknown audience → nothing.
Otherwise the kernel's turn boundary decides: `user` = this agent's turns the user sent plus the own chat in full; no
user → nothing. Other chats are read without tail-only turns. In every view the own chat of a reset web chat starts
at its reset ([CHN-45](channels-turns.md#chn-45)). If `MemoryBinder.forOrigin` throws, a strict or `members`
agent's turn that carried an origin keeps its isolation (`[security-audit]` log).
*Source: ADR 0116; ADR 0040.*
Tested by: `test/knowledgeGraphToolStrictView.test.ts` › search_turns finds only the own chat, exact scope not prefix · session_summary of another chat answers like a missing one · a turn without a chat sees nothing at all · session_summary leaves tail-only turns out under the members view; `test/agentRuntime/strictContextIsolation.test.ts` › enforce-strict: no recall, no graph hit and no transcript from the Teams chat

<a id="mem-47"></a>**MEM-47** — `members` ownership: `resolveTurnAudience` gives `known` canonical ids or `unknown`. A web
account turn, a `personal` scope or an `api` key is the sender alone; a group is every human of the roster plus the
sender, only when the provider sets `completeRoster: true` (agents left out; Teams roster entries resolve by AAD id);
no graph, no channel, an unresolvable sender or member, an incomplete or empty roster → `unknown`. Each turn written in
`members` carries `owners` = the audience (`[]` when unknown: owned by nobody); auto-promotion and MCP ingest set
`acl_owners` from them and do not promote without owners. Reads pass `audienceOwners`: a turn is admitted only when its
owners contain everyone present (no `userId` filter); curated memory when `acl_owners` contain everyone present, or it
is `manuallyAuthored` and not `auto:`-created. Turns without `owners` are invisible; plans, processes and the session
briefing are not offered. Graph decorators must forward `getSession(scope, options)`. Accepted: a person's channel
identities share knowledge only once in one user cluster (a Telegram identity without e-mail stays apart until linked).
*Source: ADR 0116; ADR 0261.*
Tested by: `test/turnAudience.test.ts` › a group with a complete roster is every member, sender included, as canonical ids · is unknown when identity resolution fails; `test/memberScopedOwners.pg.test.ts` › searchTurns: a subset of the owners sees it; a superset or stranger does not · memorable knowledge: owned by the room, or administrator-authored; `test/agentRuntime/memberScopedMemory.test.ts` › a group without a complete member list gets nothing, and owns nothing

## Entity lookup, memory routes, merge, backfill

<a id="mem-48"></a>**MEM-48** — `findEntities({ model, id })` (plugin-api 1.21.0) returns the records with that source id
(`props.id`) and model, of either system (no system filter): both backends compare as strings, the requested id
`trim()`med and the stored one not (`7` ≡ `'7'`, a stored `' 7'` never matches); an empty id returns `[]`; with
`nameContains` both conditions apply. `nameContains` is a substring search, never identity; Neon passes it to `ILIKE`
unescaped (`_`, `%` are wildcards), in-memory matches it literally. Only `OdooEntity` and `ConfluencePage` nodes are
reachable; `PluginEntity` is not.
*Source: ADR 0004.*

<a id="mem-49"></a>**MEM-49** — `/api/v1/memory` (session `idaria_user_id`, else `401 auth.required`): `GET /?limit=&cursor=`
pages with `limit` 1–500 (default 50) and an opaque `cursor` (`^\d{1,9}$`); the answer carries `nextCursor`, `null`
when nothing follows (a full page is probed with one more row). An entry the caller does not own answers `404
memory.not_found`, as an unknown id, on every route (read, owners, audit, delete; formerly `403 memory.not_an_owner`;
an invalid body is `400 memory.invalid_request`, an invalid query `400 memory.invalid_query`, both before the ownership
check; on `PATCH /:id/excerpts/:position` a position other than an integer 0–4 is `400 memory.invalid_position`, checked before the body),
except that the audit trail of a deleted entry stays readable for its owners at deletion (latest row's `afterOwners`,
else `beforeOwners`); removing the last owner is `409 memory.cannot_remove_last_owner`.
*Source: ADR 0019; ADR 0181.*
Tested by: `test/memoryRoutePagingAndOwner1853.test.ts` › pages through every entry with nextCursor · an exactly full last page offers no further cursor · GET /:id/audit of another user’s entry is 404, not 403 · DELETE /:id of another user’s entry is 404, not 403

<a id="mem-50"></a>**MEM-50** — Auto-merge counts an entry as machine-made only when `created_by` starts `auto:`, `system:` or
`scratch-reaper`, it has no `corrected_at` and is not `manuallyAuthored`. On, the detector flags from cosine
`min(0.90, kg_auto_merge_threshold)`; off (`kg_auto_merge_enabled` false, or `KG_AUTO_MERGE_ENABLED=false` when the config
lacks the field) it only flags, from 0.95. A resolution is audited as `system:auto-merge` (`AclMutationOptions.systemActor`:
nil uuid plus label, `resolved_by: null`) with the cosine. Deleting an excerpt closes its open excerpt pairs
(`closed_reason: 'excerpt_deleted'`).
*Source: ADR 0190.*

<a id="mem-51"></a>**MEM-51** — Transcript blocks (`SessionLogger`): `### HH:MM:SS.mmmZ`, `<!-- tail-only -->` directly under
the heading for a tail-only turn, user message, answer, `*Telemetrie: …*`, captured entity refs as `<!-- entities: […]
-->`. The graph backfill (`backfillGraph`) runs at boot only with `BACKFILL_AT_STARTUP=1`, as a model-gateway maintenance
run; it never rewrites a turn the graph holds (matched by chat and time in the bare or any `<agent>::` scope; its Neon
`getSession` read of every listed session marks all its turns accessed, matched or not; a decay run, if `graph_decay_enabled`, then flushes
`access_count`/`accessed_at` and lifts a COLD turn to WARM; a failed flush drops the marks, logged) and
restores a missing turn tail-only, without entity anchors and `unprotected`, under the bare directory scope; it logs
`scopes files turns existing skipped`. Accepted: with `IDARIA_INJECTIVE_SCOPE_KEYS=1` a lossy scope's stored turns are
not recognised and get a restored copy.
*Source: ADR 0123; ADR 0428; ADR 0097.*
Tested by: `test/graphBackfill.test.ts` › restores the session and its turns, tail-only and without entities (#2724) · no replayed turn reaches cross-session recall, marked or not (#2724) · touches no field of a stored turn but its id
