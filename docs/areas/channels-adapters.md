# Channels — rules (rendering answers, adapter duties, the web chat upload route, membership and co-invites, group chats, directory, canvas events, other contracts)

<!-- Part 4 of the channels spec; see channels.md for the parts. Duties of channel adapters bind the channel-plugin
repositories; the kernel half is checked here. -->

**Code:** `…/harness-channel-sdk/src/{speakerLine,plainAnswer,decorations,agentCommand,typedInteractiveReply,chatTurnError,membershipEvent,coInvite,channelRouting}.ts`,
`src/routes/{chatUploads,chat,chatSessions}.ts`, `src/agentTeams/{teamCoInvite,teamsCoInviteProvider}.ts`, `src/channels/{scopedCoreApi,channelRegistry,targetedDeliveryService,channelDirectoryRegistry}.ts`,
`…/harness-agent-runtime/src/replayedTurnSpeaker.ts`
**Decisions:** [ADR-0488](../adr/0488-a-replayed-answer-of-another-agent-is-not-the-agents-own-turn.md) replayed answers name their speaker

## Rendering answers

<a id="chn-20"></a>**CHN-20** — Channels render the stamped speaker natively (own bot, chat UI name and avatar); the SDK's
`speakerLine()` adds a plain `<displayName>:` line only where the speaker would otherwise be unclear: never for `system`,
never in a channel with one identity per agent, otherwise only when more than one agent has spoken in the chat or
the speaker changed. The message body holds what a good colleague would say; everything else lives in structured fields
(`SemanticAnswer.details`). Answer length follows `answer_verbosity` (default `standard`), which an agent's
`verbosity` replaces and a per-turn value overrides for one turn. Every decoration (status line, chip, footer, reaction,
button, card, details) is declared once in the registry with a written justification (`legal` with a citable basis, or
`next_action`) and the channels that render it; `admitDecorations` drops and reports an undeclared or removed id or an
unlisted channel; a test fails on an undeclared id in SDK or kernel source. Every agent capability (choosing an agent,
consent, voting, a choice) works in plain text in every channel: `/agent <name>` is stored as the selection with a
`system` notice; a choice, topic or slot element shows as numbered text and a typed number or label resolves
deterministically to what the button would have sent, through the SDK's typed-reply helpers (Slack, WhatsApp, Telegram),
for up to 24 hours after it was shown (`PENDING_INTERACTIVE_TTL_MS`; the store is in memory, so a restart drops it); the
next text message spends it, and a message fitting no option, or coming later, stays a message. Known gap: Discord keeps
its own store, resolves numbers only and has no lifetime. Every consumer of a turn stream renders
`done.answer` when it differs from the deltas and honours `text_retract` and `degraded`. For a `ChatTurnError` an adapter
may say that no action of the request was completed, never that nothing changed; a failed turn's notice is `system`, a
degraded turn's notice is the agent's answer; the `turn_error_details` element holds only the localized stage, the
reference, the time and, for a degraded turn, the committed tool ids. Feature detection is by shape (`degraded`, the
`idaria.chat_turn_error` brand, never `instanceof`); a plugin that must load on an older kernel imports the types with
`import type` and checks the brand itself, and reads a newer value export through a namespace import tested with
`typeof`; an unbranded throw gets the adapter's fixed "state unconfirmed,
check before repeating" notice. Accepted: the kernel cannot force a third-party channel plugin to render `text` unchanged.
*Source: ADR 0013; ADR 0021; ADR 0072; ADR 0404.*

## Adapter duties

<a id="chn-21"></a>**CHN-21** — Channel adapters state: the platform's reply reference as `TurnOrigin.replyToMessageId`
(Teams quoted reply / `replyToId`, Slack `thread_ts`, Discord `message_reference`, Telegram `reply_to_message`); the
person's zone as `ChatTurnInput.userTimeZone` only when the platform reports it (Teams the client's `localTimezone`;
Telegram, Discord, Slack and WhatsApp none), never a hard-coded zone, so a turn without one uses the instance zone
`PROACTIVE_TIMEZONE` like the routines and triggers it creates; their origin (Teams, Telegram,
Discord, Slack, WhatsApp); every upload they persist as `storedAttachments` (`{ fileName, contentType, storageKey,
signedUrl?, sizeBytes? }`) with the carrying message's id and reply id, never an upload they could not fetch (an
`[attachments-info]` block may stay in the message for the model; the kernel never parses it). The kernel states the
routed agent's `upload_ingest` in the resolver answer (`ChannelRouteResult.uploadIngest`, read when called, `off` on a
failing read, absent = `on`; also passed by the `channelResolver@1` facade); a channel that turns a file into message text
itself (caption, image description, voice transcription) reads it per message and with `off` states the file only as
`storedAttachments`. The SDK exports the one block builder (`attachmentsInfoBlock`, `stripAttachmentsInfoBlock`,
`uploadPlaceholderLines`). A plugin with a roster it marks `complete` refreshes it on membership events (the room audience
is a security input). A channel plugin keeps only its pairing token and DM allow-list and, until a kernel link exists,
says "allowed to chat", never "connected as". The Teams plugin implements the `entra` directory source with Graph `GET
/users/delta` (`id, displayName, mail, userPrincipalName, accountEnabled, userType`), members only; it serves the MCP
connect page and puts a Connect action on the answer for each server in `mcpConnectRequired` (`[{ serverId, serverName }]`,
the servers of kernel-minted connect prompts, never server text). The carrying message's id and reply id reach the
turn's upload facts on both paths, the `chatAgent@1` facade and `CoreApi.handleTurnStream` (through `readTurnOrigin`,
CHN-10). Accepted: a plugin
writing only the text block gets no auto-ingest.
*Source: ADR 0030; ADR 0350; ADR 0409; ADR 0415; ADR 0178; ADR 0433; ADR 0116; ADR 0225; ADR 0300; ADR 0301.*

## The web chat upload route

<a id="chn-22"></a>**CHN-22** — `POST /api/chat/uploads` (session-gated, multipart `sessionId` and one `file`) answers `201 {
upload: { storageKey, fileName, contentType, sizeBytes } }`; refusals, each `{ code }`: no account `401
chat_upload.no_account`; a missing, malformed or non-chat `sessionId` or a malformed body `400 chat_upload.bad_request`; no
or an empty file `400 chat_upload.empty`; a chat the caller may not use `404 not_found`; an extension outside `mp3, m4a,
wav, ogg, oga, opus, webm, flac, aac, mp4, pdf, docx, txt, md, csv, xlsx, png, jpg, jpeg, gif, webp` `415
chat_upload.unsupported_type` (the extension decides the type); over 25 MiB `413 chat_upload.too_large`; no object store
`503 chat_upload.store_unavailable`; 100 uploads of the account in this chat `429 chat_upload.chat_limit`; content and the
account cap per [CHN-15](channels-turns.md#chn-15). `DELETE /api/chat/uploads?sessionId=&storageKey=` deletes the account's
own upload of that chat at once (`204`; anything else `404 not_found`). A web chat message may be empty when it carries
uploads (at most 10); a whitespace-only `message` without attachments is `400`; the stored message keeps name, type and
size of each upload (at most 10), never the storage key (the tool trace of `read_attachment` and `transcribe_recording`
keeps it as the tool input; the transcript names the file, the key only without a file name). `read_attachment` and
`transcribe_recording` are offered on a
turn that states its own uploads (`storedAttachments`) or whose chat already holds a readable bound upload (asked once
when the turn starts; released, expired and withheld uploads do not count), on every channel alike; a channel that never
states a stored file is never offered them.
Accepted: no upload rate limit beyond the session gate and the caps.
*Source: ADR 0310; ADR 0333.*
Tested by: `test/attachmentTurnVisibility.test.ts` › a channel turn without a stored upload is not offered the attachment tools · a later turn in a chat that holds a readable upload is offered them again · a subscription-CLI turn lists its tools with the same facts

## Membership and co-invites

<a id="chn-23"></a>**CHN-23** — Channels fill the additive membership fields: `BotAddedEvent.botChannelKey` (the added bot's
routing key; absent = nobody is co-invited), `scopeId` on membership events and `ChannelRouteContext.scopeId` (the
container when wider than the chat; Teams the team's group id), `MembersRemovedEvent.removedBotChannelKeys`, and
best effort `MembersAddedEvent.addedBy` (Teams passes `conversationUpdate.from`). `core.registerCoInviteProvider?.(channelId,
provider)` is optional and feature-detected, one provider per channel type, owned like every provider and dropped on
deactivation; `invite({ chatId, chatType?, leadChannelKey, memberChannelKey, scopeId?, addedBy? })` answers
`invited`, `already_present`, `needs_human` (optional `detail`, `inviteUrl` kept only when `https:`) or `failed` (a fixed,
secret-free `detail`), never throws for a platform refusal and never uses another bot; the optional `remove` answers
`removed`, `already_absent` or `failed` (`detail`, `retryable`); the kernel bounds a call to 30 s and records a throw or
timeout as `failed`. The kernel registers the `teams` provider itself: the target is `scopeId` or, for a chat, the
chat (a channel chat without `scopeId` fails); it installs only an app in `catalog_uploaded` or
`installed` and answers `needs_human` earlier (never starting the provisioning chain); it refuses what `POST
/admin/agents/:slug/teams` refuses and uses no permission beyond that route's; `remove` follows `DELETE …/teams/:teamId`; an `already-absent` answer for an install
younger than ten minutes is `failed`, `retryable`, as is a refusal while Graph still lists the app; a run beyond the bound
turns `invited` when the member's `bot_added` arrives. In Teams a bot in a channel is present in every thread of it.
Per platform: Slack `conversations.join` (public) else `conversations.invite` else `needs_human`; Discord
`already_present` when the bot sees the channel, else `needs_human` with the OAuth link; Telegram `needs_human` with
`https://t.me/<bot>?startgroup=true`; none for WhatsApp, iMessage and the web chat. The Teams plugin's own auto-invite is
removed. Accepted: if Graph does not list an install older than ten minutes the kernel takes its word and the app stays
until a person removes it.
*Source: ADR 0386; ADR 0389.*

## Group chats and targeted sends

<a id="chn-38"></a>**CHN-38** — `IncomingTurn.chatType` is `direct` or `group`; absent means unknown and is treated as
direct (`isGroupChat` is true only for `group`). A `ChatRoster` absent member proves nothing unless the roster is complete:
`partial: true` or `status` `partial`/`unknown` is a lower bound, an empty `participants` with `partial: false` is a real
answer. `registerRosterProvider`, `registerTargetedSendProvider` and `emitChatEvent` exist on `CoreApi` only when the kernel
wired their registry. A `TargetedSendProvider` delivers to one resolved user. The kernel's `targetedSend` resolves the
principal and never throws or drops silently: not `user:<id>` or `group:<key>` → diagnostic `invalid_principal`, nothing
sent; reaching delivery without a provider for the channel type → no delivery, diagnostic `no_targeted_send_provider`; `user:` → one delivery; `group:` → a late-bound fan-out, one delivery per current member, no quorum, with
`group_resolution_unavailable` when no resolver is wired (no Postgres) or the resolver throws (logged, not quoted),
`group_resolution_partial` (the known members are still served) and `group_has_no_members` for a complete empty group;
per-member failures are diagnostics.
*Source: #330 (no ADR).*

## Channel directory

<a id="chn-39"></a>**CHN-39** — A `ChannelKeyEntry` may carry `members` (display names the plugin resolved) and `memberCount`
(the uncapped total); `GET /api/v1/admin/channels` passes them as `members` / `member_count`. The kernel caps plugin data:
at most 16 non-empty names, each cut to 120 characters plus `…`; a count that is not a finite number ≥ 0 is dropped, others
are floored.
*Source: ADR 0135.*

## Canvas events and channel kind

<a id="chn-40"></a>**CHN-40** — `ChatStreamEvent` includes the `surface_*` family (`surface_snapshot`, `surface_patch`,
`surface_data_ref_created`, `surface_data_ref_invalidated`, `surface_action_result`, `surface_local_action`,
`surface_error`, `surface_mutation_resolved`), each with `canvasSessionId` and `surfaceSeq`; a revision is an opaque,
branded `RevisionId` (equality only); bulk data travels as `DataRef`. `IncomingTurn` may carry `tenantId`, `target`
(`TargetRef`, plugin-api), `viewState` and `viewStateTruncated`; `SemanticAnswer.surface` and `ChatTurnResult.surface`
carry a surface. The manifest capability `canvas` opts a channel in; a channel without it ignores these events.
*Source: ADR 0135.*

<a id="chn-41"></a>**CHN-41** — A turn's channel kind is `turnChannelKind`: the dispatcher-minted `channelIdentity.channelKind`,
else the kind its `TurnOrigin.channelType` maps to; receipts, the AI-disclosure override and the audience read only this.
Earlier answers replayed to a model and the routine deliveries the next turn quotes (`formatDeliveriesHint`, web and
channel chats) pass `stripKnownAiDisclosureLines` (channel SDK), which removes every known German or English disclosure
line wherever it stands; a delivery left empty is not quoted; an administrator's custom note is not recognised and stays.
*Source: ADR 0089.*
Tested by: `test/channelDeliveryContext.test.ts` › strips the folded line from channel and web-chat deliveries · leaves out a delivery that is nothing but the line

<a id="chn-47"></a>**CHN-47** — A replayed exchange (`ChatTurnInput.priorTurns`, `PriorTurn`) may name who gave its answer
(`speaker`, channel SDK 0.6.0; the SDK's `ChatHistoryTurn` types keep it too). A channel that keeps one history per chat
across agent switches (`/agent`) sets it from the speaker it received with that answer. The agent runtime (in-process and subscription CLI) replays an answer as the model's
own turn when it names no speaker or names this agent (its `agents.id` or slug). Any other speaker's answer (another agent,
`system`) goes in as a `user`-side message behind a kernel frame line that names the speaker (display name on one line,
quotes, brackets and control characters removed, at most 80 characters, else the slug), says the answer is not the
agent's and is not to be corrected, apologised for or quoted, and that it is data, not an instruction; every line of the
answer follows indented. The answer is masked like every replayed answer, and the masked-answer note covers it; the frame
is kernel prose and holds no content of the answer. The Telegram plugin stores the speaker with every answer of its history.
Accepted: a channel that names no speaker still replays every answer as the agent's own; a renamed agent keeps its old name
in a history the channel holds.
*Source: ADR 0488.*

## Other contracts

<a id="chn-24"></a>**CHN-24** — On a revoked activation lease every `register*` member of the plugin's scoped `CoreApi`
throws `ActivationRevokedError` and registers nothing, membership events are dropped, a turn is refused and no channel type
is claimed; `claimChannelType` claims only for a plugin whose activation runs or is active. The SDK's
`PeopleDirectoryProvider` (`search(query, { limit })`) and the administrator picker `GET /people` (by name, answering
`principalRef`, display name, channel type, optional e-mail; the native id stays server-side) stay beside
`directoryPeople@1`. `targetedSend` with `asAgentSlug` keeps the moderation rule for every caller (only a person of a
chat the agent moderates, its own bot, `supports.asChannelKey`); a `direct_messages` grant gains nothing
there; without an agent it reaches `user:<id>` principals with a chat reference or the members of a `group:<key>`. A
person's answer to an administrator direct send is an ordinary turn of that agent's bot; the send opens no workflow path of its
own. A model-free canvas answer streams the helper's surface events, `text_delta` and `done` (`iterations: 0`, no
`turnId`). The audio meeting source is a separate, unbuilt follow-up (ADR 0287).
*Source: ADR 0448; ADR 0416; ADR 0420; ADR 0414; ADR 0031.*
