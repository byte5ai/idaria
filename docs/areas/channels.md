# Channels — rules (reactions, question cards, bot identities, the channel contract, WebSockets, the public chat API)

<!-- Part 1 of the channels spec; the parts are channels.md and the files channels-*.md beside it. Paths are relative
to `middleware/` unless they name another top folder. Channel adapters live in their own repositories
(`byte5ai/idaria-channel-*`); rules about them bind those repositories. -->

**Code:** `src/channels/` (`chatSendService`, `scopedSendService`, `questionCard`, `routeRegistry`, `scopedCoreApi`,
`webSocketRegistry`, `channelSessionLifetime`, `dynamicChannelResolver`), `src/platform/agentBotService.ts`,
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
`card` in a direct message is dropped before the channel sees it. Known deviation: see [#2895](https://github.com/byte5ai/idaria/issues/2895). Accepted: the kinds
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

## The channel contract

<a id="chn-5"></a>**CHN-5** — A channel package exports `ChannelPlugin.activate(ctx, core)` returning a `ChannelHandle` whose
`close()` releases everything; `CoreApi` is all it calls (`handleTurnStream`, `registerRoute`, `registerRouter`,
`resolveIdentity`, `log`, plus optional capabilities). A turn goes in as `IncomingTurn` and comes back as `ChatStreamEvent`s
or a folded `SemanticAnswer`; the plugin renders platform formats; outgoing types change additively within a major. Every
capability added after the first contract is an optional method the channel feature-detects; the kernel never assumes a
plugin implements a newer provider. `ExpressRouteRegistry` mounts each channel route once and reads its handler from a
mutable record and a per-channel `active` flag: deactivation answers `503 channel.inactive`, re-registration by the same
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
