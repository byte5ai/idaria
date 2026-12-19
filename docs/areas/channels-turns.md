# Channels — rules (text questions, turn origins, the web chat route, scopes, attachment reads, chat deliveries, Teams)

<!-- Part 2 of the channels spec; see channels.md for the parts. -->

**Code:** `src/channels/{openCardQuestions,channelDispatcher,turnOriginGuard,attachmentByteReader}.ts`,
`src/routes/{chat,chatTurnStop,chatSessions,chatDeliveryEvents,chatUploads,chatUploadContent}.ts`, `…/harness-channel-sdk/src/{scopeId,turnOrigin,questionCardText}.ts`,
`src/services/teamsTargetDirectoryCache.ts`, `src/platform/{teamsDelegatedChatActor,teamsProvisionerService}.ts`
**Decisions:** [ADR-0477](../adr/0477-where-people-and-agents-talk-is-a-chat-in-code-and-schema.md) chat in code,
[ADR-0484](../adr/0484-a-person-can-stop-a-web-chat-turn-and-it-keeps-its-partial-answer.md) stopping a web chat turn

## Questions as text

<a id="chn-9"></a>**CHN-9** — Where a channel shows no cards, the kernel posts the question as text and keeps it open. One
deterministic renderer (`renderCardAsText`) and parser (`parseCardReply`) live in the channel SDK; no model reads the
reply. The text shows the question's help and, for a number or date, the expected form; a date reply is `DD.MM.YYYY`
or `YYYY-MM-DD` and must exist in the calendar, a number reply reads a dot before groups of three digits as a thousands
separator (`1.500` = 1500) and one comma or dot otherwise as the decimal mark. Only one-question cards go out as text
(an assignment only with a fixed candidate list, or with members when a person can only take it over themselves); a card
that cannot is refused and nothing is posted; a text card cannot be updated. The question is kept in
`open_card_questions` (channel type, chat, posted message id, agent, card,
`as_poll`, expiry = the card's close, else 24 hours, at most 7 days; expired rows deleted on the next write); native cards
are not stored. A reply counts when it points at the question's message, or when it addresses the bot and the question is
the only open one of the chat (never for a free-text question, never a forwarded message); with several open
questions only a reply pointing at the message counts. A question belongs to the identity that posted it. Anyone in the
chat may answer until it closes; each answer is one `card_answer` event, the receiver decides which counts; a
message that does not fit stays a message. A poll sent as text is answered as `{ optionId }` or, with several answers
allowed, `{ optionIds }`, with the poll id as card id. Accepted by the owner: posted text questions are stored up to seven
days; multi-question cards have no text path; member names are not resolvable from text, so a member assignment accepts
only self-assignment.
*Source: ADR 0144.*

## Turn origins

<a id="chn-10"></a>**CHN-10** — `TurnOrigin` (channel SDK) carries `channelType`, the chat's `ScopeId`, optional
`container` (`team` | `tenant`), the speaking `principal`, `chatType` and the platform's `channelChatId`,
`messageId`, `replyToMessageId` (opaque, never parsed, trimmed or re-cased), plus `speaker` and a Teams `entraTenantId`; it
is optional and built by the channel adapter. A plugin that sends none gets a context-free turn. At intake
`readTurnOrigin` keeps `channelType`, `scope`, `container`, `principal`, `chatType` (only `group` or `direct`),
`channelChatId`, `messageId` and `replyToMessageId` (each only as a non-empty string of at most 512 characters, kept
verbatim), `speaker` (only with a `kind` of at most 64 and an `id` of at most 512 characters and, if stated, a
`displayName` of at most 256, copied as plain data) and, from a Teams origin, `entraTenantId` as a GUID; a non-object
`container` voids the origin, while a bad `principal`, `chatType`, id or `speaker` is dropped field by field and the
rest of the origin stays. An origin with `channelType` `http` is dropped and
`api` is accepted only from `@idaria/channel-api` (the turn runs context-free, `[security-audit]` line). HTTP routes never
derive an origin from caller labels (`scope`, `sessionId`, `'http-default'`, `x-user-id` are transcript labels): the web
chat builds `webAccountOrigin(idariaUserId)` = `{ channelType: 'http', scope: { kind: 'personal', userId },
chatType: 'direct', speaker }` only from the session's `idaria_user_id` (else context-free); the public API states
`apiKeyOrigin(keyId)` with `userId: 'key:<keyId>'`, never from `chatId`. Accepted: the kernel trusts an installed
channel plugin's statement about container and chat; the API channel is trusted to name the key it authenticated.
*Source: ADR 0145; ADR 0182.*

<a id="chn-13"></a>**CHN-13** — A turn origin's channel type is checked against the calling plugin. `chatAgent@1` and
`channelResolver@1` are handed out per caller: their `chat`/`chatStream` and every resolver answer's `chatAgent` drop an
`origin` or a `channelIdentity` of a channel type the caller does not hold (also an empty one), with a `[security-audit]`
line, and the turn runs context-free; a plugin gets only the guarded `agent` of the bundle, never the raw agent runtime or
stores. "Holds" = the types the plugin claimed, else what its manifest derives; `http` is never allowed and `api` only for
`@idaria/channel-api`. The scoped `CoreApi` stamps `IncomingTurn.channelId` with the plugin's id and refuses a turn stating
another plugin's channel type ([PLG-69](plugin-platform-identity.md#plg-69)); there the reserved `http` and `api` origins
are left to the dispatcher's check above. Accepted: a plugin that is not a channel loses any origin it states.
*Source: ADR 0302; ADR 0409.*

## The web chat route

<a id="chn-11"></a>**CHN-11** — The web chat is a kernel HTTP route, not a channel plugin: `/api/chat/stream` answers
`application/x-ndjson` (one event per line, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`, not SSE)
with a `heartbeat` every 2 s; the public API uses the same framing. A session is pinned to one agent: the first turn
stores a snapshot with the slug before the agent runs, creating a missing chat
([AUT-43](auth-ownership.md#aut-43)); later turns reuse it, a request naming another slug is `409 agent_mismatch`; `/agent …`
typed in the chat goes to the management layer and releases the pin when the selection changes; `POST
/api/chat/sessions/:id/re-snapshot` drops it; each turn in a chat pinned to a disabled or deleted agent gets the routing
notice ([AGT-4](agent-model.md#agt-4)), and only a pin whose slug now names another agent answers `503
agent_unavailable` ([AGT-53](agent-model.md#agt-53)). Identity is the session's (`mcpUserKey` from the session's
OAuth-shaped `sub`/e-mail, the routines principal from `idaria_user_id`; never `x-user-id`; unset without a
substitute). Its channel type is `web`, backed by its own proactive sender, so a routine created in a chat delivers into
that chat. Session documents are server-held and merged: a `PUT` keeps server-written
proactive messages the body lacks and keeps their stored text and privacy evidence (a client can neither drop nor rewrite a
delivery; `resetAt` and the pin are server-owned); an empty `messages` array is not a clear; the explicit clear is
`POST …/reset`, which first stops a running turn of the chat ([CHN-46](#chn-46)), also drops deliveries and stamps `resetAt`. Only web
chats are web chat sessions: a server-mirrored document (a non-web id, every message id `srv-`, no owner) is purged on list, never
created, and a client pushing one back gets `409 server_mirrored_session`. `scope` and `sessionId` stay transcript labels
(a signed-in account's are prefixed `<account>~`). Ownership follows [AUT-43](auth-ownership.md#aut-43); deleted chats stay deleted ([AUT-116](auth-ownership.md#aut-116)). Accepted: the web
chat does not pass through `handleTurnStream`, so behaviour added there must be produced again here; NDJSON has no resume.
*Source: ADR 0146; ADR 0182; ADR 0244; ADR 0493.*

<a id="chn-46"></a>**CHN-46** — `POST /api/chat/stop` `{ sessionId }` (or a debug `scope`) stops the chat's running
`/api/chat/stream` turn ([TRN-77](turn-pipeline-origin.md#trn-77)), with the owner check of `/api/chat/steer`. A turn is
listed from the moment its request arrives, so a stop sent during agent resolution starts it already stopped. It waits up
to 5 s for the turn to end and answers `{ status: 'stopped' | 'stopping' | 'not_running' }`. A closed connection
(reload, closed tab) does not stop a turn: it runs on and is mirrored as before. Where the agent holds text until the
fact check's verdict (`enforce`) the stopped answer is empty. Reset waits up to 10 s for a stopped turn to end before it
clears. A stopped turn is mirrored once, as the assistant message after its question with `stopped: true` (no second
copy of the question): it replaces a failed answer the client saved after its question, and lands in no chat reset
since and empty of the person's messages. A `PUT` keeps the flag; it counts as neither success nor failure for the
agent's health. Accepted: running turns are known per process, so with several instances a stop or reset reaches only
the instance running the turn (sticky sessions, as for steering); the buffered `POST /api/chat` cannot be stopped; a
turn that outlasts the reset's wait still records into memory; when the browser fell back to "Aborted." and saves
after the mirror, the chat shows "Aborted." while memory keeps the stopped text.
*Source: ADR 0484.*

<a id="chn-44"></a>**CHN-44** — The session logger mirrors a finished turn into a web chat session only for a web session scope
the client created (not `http-*`, `teams-*`, `routine:<id>` or a canvas scope; nothing without a chat store). The mirrored
answer is the user-facing one: `stripRuntimeNotes` removes every `<!-- <writer>:rendered_table|rendered_attachments … -->`
note, recognised by shape, not writer name; the session log keeps them for recall, within its 6,000-character answer cut
(a note behind a longer answer is lost). `query_knowledge_graph` strips the notes the same way from the answers its
turn hits return (`search_turns`, `search_turns_semantic`, `session_summary`); the searches cut their 480-character
excerpt after that. A `NO_REPLY` turn is mirrored silent and empty. The mirrored answer shows speaker, tool trace and
duration like a browser-saved one: `/api/chat/stream` folds the trace from the events its stream releases, also after the
mirror, and takes the speaker from `done`, else routing (`/api/chat`: speaker only); both messages start at the turn's
start. Accepted: model, nudges, fact-check verdict and privacy receipt stay with the browser. A turn that began before the chat's last reset (`resetAt`) is not mirrored, so a chat reset while a turn ran
stays empty; the turn's start is when it entered the list of running turns ([TRN-31](turn-pipeline-origin.md#trn-31)),
and a turn whose start is unknown is mirrored. Both times are wall-clock milliseconds: a turn that began in the reset's
millisecond is mirrored, and a clock stepped back after a reset can keep a later turn out of the chat. The reset does not
stop the running turn: it runs to its end on the server, tools included, and is still written to the session log and the
graph; stopping it is an open point.
*Source: ADR 0146.*
Tested by: `test/chatSessionMirrorTrace.test.ts` › a streamed turn shows the speaker, the tool trace and its duration
Tested by: `test/chatSessionResetMirror.test.ts` › a streamed turn that began before the reset leaves the chat empty · a non-streamed turn that began before the reset leaves the chat empty · a turn that began after the reset is mirrored · drops a turn that began before the reset
Tested by: `test/knowledgeGraphTool.test.ts` › search_turns returns the answer, not the provenance note · session_summary returns the answer, not the notes

<a id="chn-45"></a>**CHN-45** — A reset web chat starts over in its agent's context: the agent runtime reads the chat's `resetAt` from
the chat store per turn (only for a web chat scope) and passes it as `historyStartsAt` to the context assembler and the
session briefing, and per call to the agent's own `query_knowledge_graph`. The session tail leaves out every turn written
before it (or with a time that does not parse); the briefing leaves out such turns, summaries and open tasks, so it
neither summarises nor reuses a summary of them. The graph tool reads this chat's session from the reset in every query
(`session_summary`, both turn searches, `find_entity`, `list_sessions`, `stats`); a reset chat with nothing written
since reads like a missing one; a search reads that chat in a wider window of its own, so its earlier turns take no
slot of the limit. The graph keeps the turns: memory, the cross-session legs, other chats, an answer's `kg_graph` walk
and a plugin's `knowledgeGraph@1` reads still reach them, as the reset dialog says ("memory stays"). A turn counts by the time it is logged, at its end, so a turn still
running at the reset counts as written after it. A failing read costs the bound, never the turn; without the kernel's record of the turn, an isolated
turn's tool bounds the chat of the turn scope. A `sessionBriefing@1`
provider must honour `historyStartsAt`.
Tested by: `test/chatResetRecall.test.ts` › leaves out every turn written before the reset · recalls nothing of the chat right after the reset, like a fresh chat · summarises only the turns written since the reset · is empty when nothing was written since the reset, and reuses no older summary · lists only open tasks written since the reset · passes the chat reset to the tail and the briefing · a failing lookup costs the bound, never the turn
Tested by: `test/chatResetGraphTool.test.ts` › session_summary of the reset chat starts at the reset · a reset chat with nothing written since reads like a missing one · search_turns leaves the earlier turns of the reset chat out, other chats in · find_entity, list_sessions and stats count only what the reset chat kept · under enforce-strict the own chat also starts at the reset · earlier turns of the reset chat take no slot of the search limit · passes the chat reset to query_knowledge_graph · bounds the graph tool of an enforce-strict turn as well
Tested by: `test/buildAgentRuntime.test.ts` › an agent starts the recall of a reset web chat at its reset

<a id="chn-14"></a>**CHN-14** — Routine deliveries reach an open web chat as a signal: `GET /api/chat/sessions/:id/events`
opens a server-sent-events stream only for the caller's own chat (another account's or a missing chat `404`, no bindable
session `401`, a malformed id `400 invalid_id`), bound to the session (expiry, revocation, a check per 25 s heartbeat). The
web sender calls `onDelivered(sessionId, deliveredAt)` after the delivery is stored and the kernel publishes it on the
process-local `ChatDeliveryBus` (a failing signal is logged, never fails the delivery); the event is `delivery` with `{
type, sessionId, deliveredAt }` only, and the browser re-reads the chat through the owner-checked `GET`. Channel chats see
their routine deliveries through `chatContext@1` (a boundary-only service answering the recent deliveries of the
routines of that session scope bound to the turn's agent; a web scope yields nothing); the agent runtime declares it
optional and resolves it per turn; `wrapChatAgentWithChatContext` sits outside the fast lane, not for moderators,
fills `chatContextHint` only when unset, and a failing lookup costs the block, never the turn. Accepted: the bus is
process-local (other processes reach the browser by the poll); one more connection per open chat tab; a chat whose scope
changed after a routine was created gets no block.
*Source: ADR 0321; ADR 0279.*

<a id="chn-15"></a>**CHN-15** — Web chat uploads are checked by content: `uploadContentMatches(extension, bytes)` checks the
leading signature of every accepted extension (`ID3`/frame sync for mp3 and aac, `ftyp` at offset 4 for m4a and mp4,
`RIFF…WAVE`, `OggS`, EBML, `fLaC`, `%PDF-`, the ZIP header for docx and xlsx, PNG, JPEG, GIF, `RIFF…WEBP`); txt, md and csv
must have no NUL byte in the first 8 KiB unless they start with a UTF-16 byte-order mark; an extension without a signature
is refused (a test pins the two lists to each other); a mismatch is `415 chat_upload.content_mismatch` before anything is
stored. An account holds at most `WEB_CHAT_UPLOADS_PER_ACCOUNT` uploads (default 200) across its chats, counted from its
`web-chat-upload` ledger rows (`429 chat_upload.account_limit`); deleting a chat or removing a file frees rows. Both
this cap and the per-chat cap are counted again under the account's upload lock (a per-account queue in the process and,
with Postgres, a transaction-scoped advisory lock) in the step that writes the binding and ledger rows, so uploads that run
at the same time cannot pass together. The rows are written before the bytes and the transfer runs outside the lock:
a refused upload stores nothing, and one whose store write fails releases its row again. The
extension still decides the stated content type. Accepted: a signature is not a format check; the cap counts files, not
bytes.
*Source: ADR 0333.*

## Scopes

<a id="chn-12"></a>**CHN-12** — `ScopeId` (channel SDK, pure, synchronous) has six kinds: `personal`, `chat`
(optional `channelId`), `group`, `org`, `system`, `unscoped`. `unscoped` carries `reason` `absent` or `shared` (a bucket
from `'http-default'`, `'teams-unknown'`, `'unknown'`, literal kept in `token`); machine scopes are `system` with an origin
`routine`, `schedule`, `conductor` or `conductor-builder`. `isAddressableScope` (false for `system` and `unscoped`) is the
gate a consumer asks instead of keeping string lists. The string stays at the boundary (`sessionScope` is a `string`;
consumers call `parseSessionScope`, which classifies every value the tree produces and `formatSessionScope` returns
byte-identically; `teams-<id>` and `telegram:<id>` stay opaque chats). A consumer that meets `unscoped` falls
back to a key unique to the turn, never a shared bucket (`unscoped:<turnId>` for `execute`, `publish` and
`publish_rollback`, [BLD-1](builder.md#bld-1)). `unsharedChatScope` turns an
unscoped ingress result into `unresolved-<suffix>` (the platform message id or a random UUID), so no new shared bucket
appears. Accepted: the type is advisory at the boundary; a new shared literal parses as a chat.
*Source: ADR 0162.*

## Outgoing attachment bytes

<a id="chn-16"></a>**CHN-16** — Channels read outgoing attachment bytes in-process through the optional
`CoreApi.readAttachment(url)`: `{ ok: true, bytes, mediaType?, fileName? }` or `{ ok: false, reason:
'not_kernel_attachment' | 'not_found' | 'too_large' | 'failed' }`, never throwing; channels feature-detect it, and
`not_kernel_attachment` means "use the URL". The kernel ignores the URL's origin and reads only a path that resolves in
the administrator's public-path grants (else `not_kernel_attachment`; a non-http(s) URL too): a GET of path and query to the
loopback origin without credentials, `redirect: 'manual'`, 15 s deadline, 25 MiB cap (`too_large`); 403, 404, 410 →
`not_found`; other failures `failed`; the file name drops any path part; the owning plugin's router still verifies the
signature. Channels upload the bytes where the platform allows, fall back to the URL, and post a visible note when both
fail. Plugin routes under a granted prefix must not trust loopback peers. Accepted: a router trusting `127.0.0.1` would
treat these reads as local; with `loopback` in `TRUSTED_PROXY_ADDRESSES` they share one client bucket; any channel plugin
can read any granted path; an HTTPS-only kernel answers `failed`; each read is a loopback round trip buffering up to
25 MiB.
*Source: ADR 0222.*

## Teams targets and installs

<a id="chn-17"></a>**CHN-17** — `GET /v1/admin/agents/:slug/teams/targets` answers stale-while-revalidate: once a list
exists it is always answered, and when older than 15 minutes one background renewal starts; only the first enumeration
after a start is waited for (bounded; beyond it the half answers `loading`); `refresh=1` forces and waits; a failed renewal
keeps the list. Search matches names (team, chat topic, members); ids only when the text has `:` or `@` or is a run of at
least eight hex digits and hyphens. A chat install runs as the signed-in administrator when the sign-in allows it: the
integration's delegated sign-in asks for `TeamsAppInstallation.ReadWriteAndConsentForChat` (only the `…AndConsent` variant
counts) besides `AppCatalog.ReadWrite.All` and `Chat.ReadBasic`; the provisioner wrapper adds the delegated token to every
`installToChat`/`uninstallFromChat` when the stored secret carries it (team installs untouched); no sign-in, no scope,
an unreadable store or an integration older than 0.14.0 stays app-only and never blocks; the integration retries app-only on
401, 403, 404 or `ResourceSpecificPermissionsMismatch` and reports `actor` and `delegatedFallbackReason`, throws other
errors as before (no app-only retry), and keeps a removal's lookup app-only (only the write Teams reports runs
delegated); the actor is the tenant's
one delegated sign-in; a refresh asks for the scopes the stored secret carries; the token is read per call, refreshed
only when the rotation can be persisted, and never logged, stored elsewhere or returned. Accepted by the owner: a new chat
can be missing from search for 15 minutes; in chats the signed-in administrator is not in, the line still names a member
and the result says `application`; the administrator's token gains a write scope over apps in their chats; the
same person is named for installs others started; the public-client publisher app needs "Assignment required".
*Source: ADR 0378; ADR 0392.*

<a id="chn-25"></a>**CHN-25** — A channel renders the MCP input card of a parked call ([MCP-10](mcp.md#mcp-10)) like a
question card: the turn result carries `pendingMcpInput` (`PendingMcpInputCard`: `correlationId`, `serverName`,
`serverId`, `toolName`, optional `prompt`, `fields`; channel SDK, also folded into `SemanticAnswer`), every surface, rich
card or plain-text fallback, names the asking server (`serverName`) so a server cannot pose as idaria, and the answer
carries the `correlationId` back.
*Source: ADR 0138.*

<a id="chn-26"></a>**CHN-26** — The kernel holds one random installation id per database (`instance_identity`, read once
per process by `platform/instanceIdentity.ts`; a failed read is not cached), never from ENV or the hostname: a restored
backup keeps it, a new database gets a new one, and without a database the id lives as long as the process. It
authorises nothing and is not secret. `GET /api/chat/sessions` answers `{ sessions, instanceId, accountId }`
(`accountId` is the session `sub`); `PUT /api/chat/sessions/:id` with an `X-Idaria-Instance` other than this
installation's id answers `409 instance_mismatch` and stores nothing, without the header it is unchanged, and success
answers `instanceId` and `accountId`. A failed id read fails closed (500) on the list and on every `PUT`. Accepted by
the owner: a `PUT` without the header is still accepted (an old UI tab open across a reinstall can still write), and
`POST /api/chat/stream` carries no history and is not checked. The browser half is [WUI-9](web-ui-chat.md#wui-9).
*Source: ADR 0397.*

## Code names

<a id="chn-28"></a>**CHN-28** — Where people and agents talk is a chat in code and schema: `chatId` replaces
`conversationId` in every identifier, field and stored reference (`channelChatId`, `ctx.chatId`); the kernel
services are `chatMessages`, `chatSend`, `chatRosters`, `chatEvents`, `chatContext` and `moderatorChats`; the event
ids `chat.message.created` and `chat.members.added|removed`; the trigger `context_kind` and target kind `chat`; the
NOTIFY channel `chat_message_subscriptions_changed`; the environment `CHAT_MESSAGES_*`. `POST /api/public/v1/…/chat`
takes `chatId`, and its strict body refuses the old field. A name that already said `chat` for another thing keeps
it, and a new name that would collide is made specific. Four series migrate: core `0161_conversation_to_chat.sql`
(nine tables with constraints, indexes and sequences, the `…_id` / `…_ref` / `…_key` columns, trigger and function
of the subscription notify, trigger event ids, filter paths and placeholders, execution-scope and authorization
targets, references in the kernel's own shape, `ai_disclosure_frequency: per_chat`), knowledge graph
`0044_conversation_to_chat.sql` (`teams_chat_refs`, `teams_attachments.chat_id`), Conductor
`0024_conversation_to_chat.sql` (`conductor_channel_bindings.chat_ref`, `chatId` in run contexts, `ctx.chatId` in
stored graphs and drafts) and routines `0015_conversation_to_chat.sql` (`routines.chat_ref`). Each runs twice without
change; a run under way keeps its chat. `rewriteChatStoredConfig` moves the stored disclosure frequency before
plugin bootstrap ([PLG-135](plugin-platform-data.md#plg-135)). Refused by name: the five
`CONVERSATION_MESSAGES_*` variables stop `loadConfig` (`src/retiredChatEnv.ts`); a manifest naming a former
service or the blueprint addition `conversation_messages` is refused as [PLG-132](plugin-platform.md#plg-132).
Accepted: no rollback; an older Teams plugin does not start against the renamed tables; a reference a plugin
stored in its own shape keeps its field until the plugin migrates it.
Tested by: `test/chatRetiredNames.test.ts` › the kernel config does not load while one is set, and loads with the new name · rewrites installed.json once: the value is moved, every other key and plugin is kept · the loader rejects the manifest and says why; the corrected manifest loads
Tested by: `test/chatRenameMigration.pg.test.ts` › no table, column, constraint, index, sequence, trigger or function keeps the former word · triggers carry the new context kind, target kind, event ids, filter paths and placeholders · a run under way keeps its chat, and a stored graph reads the new context key
Tested by: `test/chatVocabularyGuard.test.ts` › no file outside the allow-lists spells the former word
*Source: ADR 0477.*

<a id="chn-29"></a>**CHN-29** — Three groups of names of the chat rename are frozen. (1) The literal
`conversation` in the memory key of a chat scope (`CHAT_SCOPE_MEMORY_KEY_KIND`, channel SDK): it is the first part
of the hashed tuple, and another literal would orphan every existing memory tree ([CHN-12](#chn-12)); two digests
computed before the rename are pinned. (2) Third-party wire names, only where that format is read or written: the
Bot Framework's `conversation` object, reference and `conversationUpdate`, Slack's `conversations.*` methods,
Microsoft Graph's chat resources, realtime transcription events, a CLI tool's name; the JSON in
`teams_chat_refs.ref` is Microsoft's. (3) The old table names stay in `kernelSqlRelations.ts` next to the new ones.
Not migrated: rows of `agent_trigger_audit` and `admin_audit`, `turn_receipts`, event ids a plugin chose.
Tested by: `test/chatScopeMemoryKeyFrozen.test.ts` › the literal that enters the hash is byte-identical to the former kind · a Teams chat with a stated channel id keeps its key (digest and stem) · a chat without a channel id keeps its key · a group scope is unaffected and still differs from a chat that spells the same id
*Source: ADR 0477.*
