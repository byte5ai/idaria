# Channels — rules (reactions, question cards, bot identities, the channel contract, WebSockets, the public chat API)

<!-- Part 1 of the channels spec; the parts are channels.md and the files channels-*.md beside it. Paths are relative
to `kernel/` unless they name another top folder. Channel adapters live in their own repositories
(`byte5ai/idaria-channel-*`); rules about them bind those repositories. -->

**Code:** `src/channels/` (`chatSendService`, `scopedSendService`, `questionCard`, `routeRegistry`, `scopedCoreApi`,
`webSocketRegistry`, `channelSessionLifetime`, `dynamicChannelResolver`, `dispatchService`), `src/platform/agentBotService.ts`,
`src/routes/{adminAgentBots,registeredChannelTypes}.ts`, `src/triggers/ownBot.ts`,
`packages/harness-channel-sdk`, `packages/harness-channel-api`
**Decisions:** [ADR-0134](../adr/0134-agents-own-bots-on-channels.md) one bot per agent per channel, [ADR-0135](../adr/0135-channel-plugin-contract-and-channel-type-ownership.md) channels are plugins,
[ADR-0470](../adr/0470-an-agents-account-on-a-channel-is-its-bot-in-code.md) bot in code

## Reactions

<a id="chn-1"></a>**CHN-1** — `chatSend@2` offers an optional `react({ messageEventId, reaction })`, drawn from the
execution scope like a post (action `post`, emission `data`, a caller-given emission ignored), set as the agent's own
identity, and only on a message the kernel stored for this process in this chat (resolved from the stored
inbound event, `created`/`edited` only, never from a platform id the caller names; else `not_permitted`). A channel
declares `supports.reactions`, `supports.asChannelKey` and a real `ChatSendProvider.react`; only then does
`capabilities(channelType).reactions` say yes; otherwise nothing is set (`channel_error`), checked before the scope is
drawn. The reaction is semantic: the only value is `acknowledge`, each channel renders its own thumbs-up (Teams via Bot
Connector `…/activities/{id}/reactions/like`, Slack `reactions.add` `+1`, Discord `👍/@me`, Telegram
`setMessageReaction` 👍); an unknown reaction is `channel_error`. Accepted by the owner: one more action per contribution on
the scope's budget, Teams' two reactions per second per agent; a failed reaction changes nothing.
*Source: ADR 0027.*

## Question cards

<a id="chn-2"></a>**CHN-2** — The card types are defined once in plugin-api and re-exported by channel-sdk: `QuestionCard`,
`CardQuestion` with the closed kinds `single_choice`, `multiple_choice`, `ranking`, `consent`, `assignment`, `text`,
`number`, `date`; `MessageCardAnswer`/`CardAnswerValue`; `CardUpdate` (`closed` with result lines, or `open` with a
corrected card). Card, question and option ids are 1–64 characters of `A-Z a-z 0-9 _ -`. A channel declares
`SendProviderCapabilities.card` (`kinds`, `maxQuestions`, `update`); with the open-question store wired, the kernel reports
`card: { kinds: all, maxQuestions: 1, update: false, asText: true }` (and `poll`) for a provider without native cards (a
channel-declared `asText` is ignored). The kernel validates a card like a poll and rebuilds it from known fields; refused
with `channel_error` and nothing posted: an invalid card, a card next to a poll, a kind the channel does not list, more
questions than it shows (cap 10), or a channel without cards, unless the card can go out as text (one question). The
kernel keeps no posted native card; only cards sent as text are stored. A card update follows send identity: the agent's
own bot (`no_identity`/`not_permitted`), a message subscription the calling plugin holds, `asChannelKey` (else
`no_identity`) and `card.update` with a real `updateCard` (else `channel_error`); an `open` update is re-validated. A
`card_answer` event stores typed fields; an answer outside the form refuses the event. Cards go to chats only: a
`card` in a direct message is dropped before the channel sees it, on the shared bot's targeted send and on the own-bot
direct send. Accepted: the kinds
are a closed list (a new kind changes plugin-api, channel-sdk and every adapter).
*Source: ADR 0037; ADR 0144.*

## Bot identities

<a id="chn-3"></a>**CHN-3** — A channel plugin that runs several bots registers an `AgentIdentityProvider`; the order is
plugin `identify` (no side effect), kernel check that the bot is free (`409 already_in_use` for the channel's default bot,
`409 bot_taken` for another agent's, `409 agent_has_bot` when the agent has one), plugin `provision`, kernel stores
`(agent, channel type, key)`. Secrets cross the kernel once, from the administrator's request to the plugin, and stay in
its vault: `agent_bots` has no secret column; routes never echo, store or audit them; a plugin's error text is
scrubbed of every secret before it is logged or returned. One bot belongs to one agent (`UNIQUE (channel_type,
channel_key)`) and an agent has one bot per channel (`UNIQUE (agent_id, channel_type)`). A Teams identity is tracked in
`agent_teams_identities` (key `28:<appId>`), kept out of `agent_bots` by a `CHECK`; routing reads the union.
Administrator routes: `GET|PUT|DELETE /api/v1/admin/agents/:slug/bots[/:channelType]`; Teams keeps
`/:slug/teams-identity`.
*Source: ADR 0134.*

<a id="chn-4"></a>**CHN-4** — A bot's key routes exclusively: an inbound hit on an agent's own bot key is marked
`exclusive` / `match: 'identity'`, and an adapter probing several keys prefers it over a binding or the default; the
answer leaves through the bot that received the turn; kernel-initiated posts carry `asChannelKey`, which the provider
honours or refuses (`supports.asChannelKey`). No fallback bot: an own-bot send without a bot is
`no_identity`, never another bot. The bot row outlives a soft delete of its agent (removed by the final purge), so
the bot of a deleted agent is refused, not answered by someone else. Accepted by the owner: one app registration or bot
account per agent identity (Teams needs Graph application permissions and admin consent); two identity tables; bots in
Teams never see each other, so coordination stays server-side.
*Source: ADR 0134.*

<a id="chn-30"></a>**CHN-30** — A bot key is lower case and names the platform account: Telegram `tg:<botId>`, Discord
`discord-app:<appId>`, Slack `slack-bot:<member id>`, Teams `28:<appId>`; the same string is routing key, `asChannelKey`
and `receivedByChannelKey`. `agent_bots` checks `channel_key = lower(channel_key)` (1–200 characters) and `channel_type <>
'teams'`; registering an `AgentIdentityProvider` for `teams` throws (Teams bots are provisioned by the kernel,
[CHN-42](channels-providers.md#chn-42)). `isOwnBotAuthor(key, authorId)` holds when the key equals the author id or ends in
`:<authorId>`, case-insensitively. `/agent` sent to an agent's own bot answers the `system` notice `agent_own_bot` and
stores no selection. An adapter routes a message to an agent bot only under that bot's key and answers only an
`exclusive` hit, else a `system` notice, never another agent.
*Source: ADR 0134.*

<a id="chn-31"></a>**CHN-31** — `CoreApi.registerAgentIdentityProvider(channelId, provider)` (optional, claimed and dropped
like every provider, [CHN-6](#chn-6)) offers `fields`, `identify` (checks the credentials and names the key, no side effect),
`provision(input, key)` (only for a free bot, after the kernel's checks, [CHN-3](#chn-3)), `release`, and optional
`status`, `defaultChannelKey` and `presentIn(chatId)`. The kernel bounds `presentIn` to 3 s: for
`get_chat_participants` a throw or timeout means no bots, for the discussion start's bot keys a timeout fails. Outside
Teams the Conductor's default bot key and the present bots come from this provider. A channel whose default bot has no
identity provider (Teams) registers `registerDefaultChannelKeyProvider(channelId, { channelType, defaultChannelKey() })`.
*Source: ADR 0134.*

<a id="chn-32"></a>**CHN-32** — `GET /api/v1/admin/agents/:slug/bots` lists the channels, the plugin's fields and the
agent's bot with status. `PUT …/bots/:channelType` `{ credentials }` answers `201 { ok, bot }`, or: `400 invalid_input`,
`404 channel_not_available` (no active plugin runs agent bots there), `409 agent_has_bot`/`bot_taken`/`already_in_use`,
`409 preview_draft_agent` (the draft agent of a builder preview), `422 invalid_credentials`, `502 unreachable`, `502
invalid_key` (unusable key from the plugin), `503 agent_bots_unavailable`. A plugin refusal keeps only the codes
`invalid_credentials`, `invalid_input`, `already_in_use`, `unreachable` (anything else is `unreachable`); its text is scrubbed
of each entered credential of 4+ characters (raw, and URL-encoded with all-upper or all-lower escapes; mixed-case escapes
are missed) and bounded ([CHN-19](channels-providers.md#chn-19)). A `PUT` the service refuses other than `invalid_input` is
audited `agent.bot.set` with the code only (the route's own refusals, `preview_draft_agent`, an invalid channel type, an
unknown agent, are not); an audit write that fails is logged and the response is sent anyway; `agent.bot.set` otherwise records the routing key,
`agent.bot.delete` the channel type, key and `released`, never a credential; a release error is logged by its class only. The plugin starts the bot first; row and `agent.bot.set` audit row then commit in one transaction (ADR 0482). A bot
started but not stored (conflict, failed audit write) is released unless an agent owns it now. When that lookup or the
release fails, the bot may keep running without a row: `PUT` answers `500 bot_left_running` (a `bot_taken` conflict
stays `409`), and a `PUT` with the same credentials stores it, since nobody owns the key (`provision` must accept a key
the plugin already serves); `DELETE` then removes it. Accepted: nothing retries the release on its own, because the
failure that leaves the bot is usually the database's, where a retry record would have to be written. `DELETE …/bots/:channelType` stops the bot first (`502 unreachable`, nothing removed, when the plugin
cannot), then removes the row; `released: false` when the plugin was inactive (it may still hold the token; the administrator
revokes it on the platform); no bot `404 bot_not_found`. The purge of a
deleted agent (`POST …/deleted/:id/purge`) releases all its bots first; if an active plugin cannot stop one it answers
`502 bot_release_failed` with `failed` and purges nothing; bots of inactive plugins are named in the `agent.purge` row
(`bots_not_released`).
Tested by: `test/agentBotService.test.ts` › maps a plugin refusal and scrubs a credential it echoed · a plugin that throws is a 502 and its message never leaks the credential · keeps the row when the plugin cannot stop the bot · releaseAll stops every bot of an agent before a purge and reports what it could not · a started bot that can be neither stored nor stopped is named in the answer; registering it again stores it, and it can be removed · a bot another agent took meanwhile is that agent's, also when it cannot be read or stopped
Tested by: `test/adminAgentBotsRouter.test.ts` › refuses a bot for a preview draft agent before any plugin is asked
*Source: ADR 0134.*

<a id="chn-33"></a>**CHN-33** — The routed channel types are those of the installed, non-reference channel plugins (the types
the active plugin claimed, else `deriveChannelType` of its id) plus the kernel's `web`; `GET
/api/v1/admin/agents/plugin-catalog` names them per channel plugin as `channel_types`, and the UI offers only these.
`PUT /api/v1/admin/agents/:slug/bindings` refuses a new binding under another type with `400 unknown_channel_type`
(`channel_type`, `known_channel_types`); a binding the agent already has may stay. `POST …/resolve-channel` answers an
unknown type with the same 400. Without the catalog wiring nothing is checked.
*Source: #1879 (no ADR).*

<a id="chn-34"></a>**CHN-34** — Proactive deliveries keep the bot of their chat. A channel names the bot a turn came
through as `asChannelKey` on the routine delivery reference and posts a proactive send through that bot, with
`speaker`. `ownBotRefusal`: a reference naming a bot is delivered only while that bot is the agent's own on that channel;
the trigger gate drops it before any model turn (`bot_no_longer_agents`) and at send; the routine runner refuses before the
turn and pauses the routine (also on "run now"; a failed pause is logged, the cron stays and the next fire tries again). A reference without a bot (shared bot, Teams, web) is never refused
here. A hook whose delivery reference names a bot hears only events with that `receivedByChannelKey`; an event whose author
is the receiving bot counts as no chat activity, and an agent's hooks ignore events its own bot wrote. A turn with
`conductorBinding: false` (groups, agent bots) binds no Conductor reminder target. `publishProactiveSend` returns a disposer that removes only its own sender.
Tested by: `test/triggerOwnBot.test.ts` › refuses before any model turn: the send window drops a bot that is no longer the agent's · a turn with conductorBinding false opens the scope but binds nothing for reminders · matches the author id under the channel prefix, and the key itself
*Source: ADR 0134.*

## The channel contract

<a id="chn-5"></a>**CHN-5** — A channel package exports `ChannelPlugin.activate(ctx, core)` returning a `ChannelHandle` whose
`close()` releases everything; `CoreApi` is all it calls (`handleTurnStream`, `registerRoute`, `registerRouter`,
`resolveIdentity`, `log`, plus optional capabilities). A turn goes in as `IncomingTurn` and comes back as `ChatStreamEvent`s
or a folded `SemanticAnswer`; the plugin renders platform formats; outgoing types change additively within a major. Every
capability added after the first contract is an optional method the channel feature-detects; the kernel never assumes a
plugin implements a newer provider. `ExpressRouteRegistry` mounts each channel route once and reads its handler from a
mutable record and a per-channel `active` flag: deactivation answers `503 channel.inactive` on the paths the route or
router serves (other requests under a router's prefix go on to the kernel), a failed handler answers `500
channel.handler_failed` with a fixed text and logs the detail ([CHN-19](channels-providers.md#chn-19)), re-registration by the same
channel rebinds in place, a prefix another channel owns throws; deactivated routes stay mounted for the process's life.
`DynamicChannelPluginResolver` resolves the package (uploaded, then built-in), keeps `lifecycle.entry` (default
`dist/plugin.js`) inside the package root, and imports with a cache-bust token.
*Source: ADR 0135.*

<a id="chn-6"></a>**CHN-6** — The first claim owns a channel type: each provider registry holds one provider per
`channelType`, a foreign re-registration throws, deactivation drops exactly that plugin's contributions, and the owner is
not derived from the plugin id. The channel registry hands each plugin a `CoreApi` bound to it: its id is stamped on what
it emits and registers; an event or provider for a channel type another plugin holds is dropped or refused; routes,
routers, sockets and directory sources register only under its own id; turns refuse a foreign sender kind, an API-key
sender outside the API channel and a foreign origin ([CHN-13](channels-turns.md#chn-13)). Accepted: with two plugins for one
channel type, the first to activate holds it until it deactivates.
*Source: ADR 0135; ADR 0452; ADR 0300; ADR 0302; ADR 0409.*

<a id="chn-36"></a>**CHN-36** — A channel turn goes to the service its manifest names in `channel.dispatch_service`, a bare
registry key (`canvasChatAgent`, never `…@1`), resolved per turn; without it the turn goes to `chatAgent` and per-binding
routing. Addressing by `metadata.agentId` comes first ([AGT-157](agent-model-runtime-agent.md#agt-157)). A bound agent whose
text is no `/agent` command goes to the named service inside that agent's `agent_turn` execution context and envelope
(`agentEnvelope@1`), with `locale` and the sender kept for its consultations; without that service the agent's own chat agent takes the text
turn; `/agent` stays with the management layer. An explicit
`dispatch_service` is never re-routed by the binding resolver. A structured canvas turn (an action, no text)
never runs as a model turn at an agent: without the channel's service it is refused (`error` `canvas_helper_unavailable`).
`canvasSessionId`, `action`, `canvasRefresh` and `canvasState` pass from the turn metadata into `ChatTurnInput`; classic
channels set none.
*Source: ADR 0135.*

## WebSockets

<a id="chn-7"></a>**CHN-7** — One registry is the only `upgrade` listener in the process. Channel routes
(`CoreApi.registerWebSocket`) get session-cookie authentication plus the allow-list, a payload cap of 32 MiB (a larger frame
closes with 1009), a transport-agnostic `ChannelSocket` and the channel's `active` lifecycle (inactive: new upgrades get
503); a plugin cannot opt out of session authentication. Kernel routes (`registerKernel`, never on `CoreApi`) have their own
authenticator with a 10 s deadline, a required `maxPayload` and the raw socket, and own their principal and lifetime. Before
the handshake a rejected peer gets a raw `401` or `403` and the socket is destroyed (no `101`); an authenticator that throws,
returns junk or misses its deadline answers `503`; an unregistered path `404`; only the standard reason phrase. The verdict
is the HTTP one (`evaluateSessionToken`); the handler gets the claims only; the token stays in the registry and the cookie is
stripped from the request headers. The socket's lifetime follows [AUT-7](auth.md#aut-7). An upgrade whose verdict cannot be
trusted (more than 256 revocations announced during the check) closes with `1013` before its handler runs. No verdict, no
frame: while a session check fails or times out (10 s) frames are withheld and the socket stops reading. A renewal extends
the cookie, not the socket. Accepted: a session lookup per socket at least every 5 s of traffic and every 60 s idle; an idle
socket on a replica that missed a revocation receives pushes for up to 60 s; the 32 MiB cap can be exceeded by a maximal
3-byte UTF-8 frame.
*Source: ADR 0136.*

<a id="chn-35"></a>**CHN-35** — A WebSocket path has one owner: a second channel, a channel on a kernel path, a kernel route on
any taken path, or a second kernel registration throws; the same channel re-registering replaces its handler. A kernel
route's `maxPayload` must be a positive integer ≤ 2^31−1 and its `authTimeoutMs` a positive integer within `setTimeout`'s
range (else `registerKernel` throws). `deactivateChannel` refuses new upgrades (503) and closes the channel's live sockets;
kernel sockets stay. The active flag is checked again after the asynchronous session check (deactivated meanwhile:
503). A session of any provider but `local` whose e-mail is not on the allow-list gets 403 before the handshake, and a
socket whose e-mail leaves it closes 4403 `session forbidden` at its next check. A frame withheld for lack of a verdict
goes to the handler's `onRefusedMessage`. After a close no frame reaches the handler, its sends are dropped and its
`onClose` fires at once. Every accepted socket has an `error` listener. Kernel routes get none of the session lifetime:
each enforces its credential's expiry and revocation itself.
Tested by: `test/webSocketRegistry.test.ts` › kernel and channel routes cannot share a path · deactivateChannel does not close kernel sockets or gate kernel upgrades · rejects an entra session whose email is no longer whitelisted with 403 (handler never runs)
Tested by: `test/webSocketRegistryHardening.test.ts` › maxPayload must be a positive integer that ws can represent · a channel deactivated during cookie verification answers 503
*Source: ADR 0136.*

## The public chat API

<a id="chn-8"></a>**CHN-8** — The public chat API is the channel plugin `@idaria/channel-api`. `POST /api/public/v1/chat` is its
only path exempt from the session gate (one entry in the kernel's static public-path list) and calls `handleTurnStream`, so
routing, Privacy Shield, fact check and AI disclosure apply as on every channel. It requires `chat:write`; `415` without
`application/json`; `400 invalid_request` for any unknown body field. The response is always an NDJSON stream in the shared
event vocabulary (`done.answer` authoritative, `text_delta` a preview); there is no non-streaming variant. Chats are
namespaced per key: `chatId` continues a chat for that key only, and `key:<uuid>` is the caller's
`ChannelUserRef.id`, the routing `channelKey` and the channel-directory row, so an administrator binds a key to an agent like any
channel key. The manifest declares `transport.kind: webhook` with `verify_signature: false` (the router authenticates).
Keys, scopes, administration and limits follow [AUT-1](auth.md#aut-1)…[AUT-4](auth.md#aut-4). Accepted: keys and the usage
log live in the vault, not a table (no SQL over keys; the plugin needs `secrets.runtime_write`).
*Source: ADR 0141.*

<a id="chn-37"></a>**CHN-37** — The API channel lists one channel-directory row per active key (`isApiKeyActive`; revoked or
expired keys are not bindable), keyed `key:<uuid>` with the key's label, else `API key <first 8 of id>`, under channel type
`@idaria/channel-api`. It gets the registry through `optional_requires: channelDirectoryRegistry@1`, registers it on
activation and removes it on `close()`; without the registry it still activates, only the list is missing. `chatId`
stays per chat (the memory scope); two chats of one key hit the same binding.
*Source: ADR 0141.*

## Code names

<a id="chn-27"></a>**CHN-27** — An agent's account on a channel is its bot in code; a person's channel account stays
a channel identity. Core migration `0158_bot_sign_in_mode_acknowledgement.sql` renames `agent_channel_identities` to
`agent_bots` with its constraints (`agent_bots_pkey`, `agent_bots_key_unique`, matched as strings by the store) and
the trigger `agent_bots_notify`; rows are unchanged, and the migration refuses to drop an old table that holds rows
next to the new one. Routes `…/agents/:slug/bots[/:channelType]` (answer field `bot`); blueprint manifest words
`own_bot` (requires), `own_bot_send` (adds) and the setting `own_bot_channels`; plugin-api `asOwnBot` on
`chatSend` and `targetedSend`, `AgentTurnProfile.ownBotChannelTypes`; codes `agent_has_bot`, `bot_not_found`,
`bot_release_failed`, `agent_bots_unavailable`; audit `agent.bot.set` / `agent.bot.delete`. A manifest that still
says `own_channel_identity` or `own_identity_send` is refused by name at upload, install and boot
([PLG-132](plugin-platform.md#plg-132)). Kept, because it is the person side or another record: the graph type
`ChannelIdentity`, `resolveOrCreateChannelIdentity`, `channelIdentityLinks`, the form `channel_identity`, audit
`channel_identity.link` / `unlink`; `registerAgentIdentityProvider`, `agent_teams_identities` and
`/teams-identity`; the outcome `no_identity`. Audit rows written before keep `agent.channel_identity.set`. Accepted:
no rollback (an older kernel reads the missing table as "no bots"; bots other than Teams stop routing, silently).
Tests: `botVocabularyGuard.test.ts` ("frozen: the person side keeps the words channel identity", "the manifest words
are the bot words"), `botSignInModeAcknowledgementMigration.pg.test.ts`, `retiredManifestNames.test.ts`.
*Source: ADR 0470.*
