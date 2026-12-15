# Moderators — rules (kernel side: engine binding, omissions, chat messages, own-bot send, engine turns, readiness)

<!-- Part 2 of the moderators spec; facilitators.md is part 1. Rule ids are unique across the parts. -->

**Code:** `kernel/src/platform/{moderatorGuard,moderatorEngineAttach}.ts`, `kernel/src/routes/moderationEngineStatus.ts`,
`…/harness-agent-runtime/src/{moderatorAgent,buildAgentRuntime}.ts`, `kernel/src/channels/chatMessages`,
`kernel/src/channels/{ownBotSend,chatSendService,scopedSendService,ownBotDirectSend}.ts`,
`kernel/src/agents/agentTurnService.ts`, `kernel/src/channels/sessionCapabilities`
**Decisions:** [ADR-0022](../adr/0022-native-facilitators-as-an-archetype-plugin.md) native moderators,
[ADR-0015](../adr/0015-agent-archetypes-and-archetype-plugins.md) agent blueprints,
[ADR-0467](../adr/0467-the-code-says-moderator-and-moderation.md) moderator and moderation in code

## Engine binding

<a id="fac-29"></a>**FAC-29** — The engine is the one installed plugin of kind `blueprint` whose descriptor supplies
`moderator` (`resolveModerationEngine`: `bound`, `none`, `ambiguous`); healthy candidates outrank errored ones, so a
sole errored engine still resolves `bound` and is attached, usable or not; with none or several nothing can be
granted. A blueprint plugin is granted only to agents of its own blueprint, so the engine never to a standard agent.
The engine grant is attached insert-if-absent when a moderator is created, when the engine is installed or replaced,
and at boot; an existing row (also a disabled one) is the administrator's. `GET
/api/v1/admin/agents/moderation-engine` reports `none`, `ambiguous`, `inactive`, `not_reported` or `engine_reported`.
*Source: ADR 0022.*
Tested by: `test/moderatorEngineAttach.test.ts`, `test/moderatorEngineRoutes.test.ts`

## Omissions at write and run time

<a id="fac-30"></a>**FAC-30** — For a moderator the agent routes and the Agent Builder refuse with `409
blueprint_omission`: a foreign plugin grant, a context-memory mode other than `off` (new moderators start `off`),
default-agent designation (also the DB constraint `default_agent_not_moderator`), the agent-to-agent switch and chat
policy, helpers, tool and MCP grants, schedules and a channel binding (all three write paths); routing ignores a
binding match on a moderator. It answers only through its own bot.
*Source: ADR 0022; ADR 0015.*
Tested by: `test/moderatorOmissionsRoutes.test.ts` › plugin grant: a business plugin is refused (toggle and replace) · default agent designation is refused · memory: a context-memory mode is refused · agent-to-agent: the switch and the per-chat policy are refused

<a id="fac-31"></a>**FAC-31** — A moderator is built without memory tool or binder, recall, session briefing, capture,
learning, calendar tools, fast lane and the kernel's choice, follow-up, roster and attachment tools (both loops); it is
offered only tools of the engine it is granted (no owner or grant set refuses). `moderatorAgent.ts` lets a turn reach the
model only as an engine turn or from a group (`origin.scope.kind` `group`, or `chat` with `chatType: 'group'`; `chat`
alone is private) while the engine is usable; a group without a usable engine gets a fixed "not set up" answer, any
other turn a fixed refusal, without model call, session log or capture; a private message a running process of the
engine answers (`privateTurn`) gets that answer instead. While the engine holds a subscription reading every message of a chat (not `addressed`), the
agent's channel turn there is suppressed (empty answer, no model call).
*Source: ADR 0022.*
Tested by: `test/moderatorOmissionsRuntime.test.ts` › memory tool: not offered, not granted, not dispatched · recall, capture and learning jobs are not wired · fast lane: never consulted; a private request gets the refusal without a model call · plugin grants: only the engine plugin tools are offered and run

## Chat messages (`chatMessages@2`)

<a id="fac-32"></a>**FAC-32** — Only with Postgres. `emitChatMessage` stores an event only when the receiving identity
(`receivedByChannelKey`) holds a subscription for the chat (channel keys lower-cased); `isAllMessagesSubscribed` is a
synchronous lookup that never throws. The author comes only from the platform event: `author.principalId` =
`user:<lower-cased channel user id>`. The kernel assigns revisions (`created` 0, each edit or delete highest + 1); the
adapter's counter is a hint (`adapter_revision`, kept only within 0..1,000,000) that an edit takes when higher, so
revisions can skip; reactions and card answers carry the
revision they refer to. One `dedupe_key` per platform event. `getEvent` gives `undefined` for other chats and for events
before the subscription; `listSince` returns strictly after the cursor, `nextCursor` only when more exist; a failing live
handler is logged and not retried; the consumer calls `listSince` itself to catch up.
*Source: ADR 0022; ADR 0026.*
Tested by: `test/chatMessagesHub.test.ts` › drops an event when the receiving identity holds no subscription · stores the platform-stated author and derives the principal · assigns revisions itself: an adapter that restarts at 1 cannot rewind them

<a id="fac-33"></a>**FAC-33** — Only the engine plugin subscribes, only its own processes. Refusals: `unavailable`
(missing fields, no execution store, agent not active, unreadable permissions), `not_moderator` (blueprint does not add
chat messages), `no_identity` (no own bot; never the default bot), `no_scope`, `session_state`, `not_reserved` (mode
`all` needs the reservation; a process that never held it), `not_present` (bot not observed in the chat), `not_ready`
(mode `all`, also when raising an existing subscription to it, needs a readiness provider that reports ready). The kernel
ends a subscription when the plugin is inactive, the agent disabled or deleted, its own bot gone, or the process has no
open scope; reconciled after boot, every `CHAT_MESSAGES_RECONCILE_INTERVAL_MS` (60 s) and on install or uninstall.
Events go `CHAT_MESSAGES_GRACE_MS` (6 h) after their subscription ended, whatever their age, and separately once older
than `CHAT_MESSAGES_MAX_AGE_DAYS` (30) unless their subscription is still active with a process, so an event older than that can go before the 6 h
once its subscription ended; the purge runs every `CHAT_MESSAGES_PURGE_INTERVAL_MS` (10 min), deletes at most 1,000,000
events per run (ended subscriptions first; the age pass runs only on budget left, the rest waits for later runs) and
does not reload the subscription cache itself (deleted subscription rows notify LISTEN; events alone do not).
*Source: ADR 0022; ADR 0026.*
Tested by: `test/chatMessagesHub.test.ts` › refuses a channel that never declared delivery of all messages
Tested by: `test/chatMessagesLifecycle.test.ts`

## Own-bot send

<a id="fac-34"></a>**FAC-34** — The sending identity is `registry.botFor(slug, channelType)` only; without it, or without
`supports.asChannelKey`, `no_identity`, never the default bot. A group post is authorized by an execution scope of the
process whose targets include the chat (`chatSend@2`). A direct message through `targetedSend` with `asAgentSlug` goes
only to a person on the roster or an author of a stored message of a chat a process of the calling plugin subscribed for
this agent, else `not_permitted`; group principals are invalid there. Mentions (`user:<id>` or native id) are resolved by
the kernel to the roster's `ChannelUserRef` (Teams: Entra object id), unknown people stay plain text, and without
`supports.mentions` the text goes without mentions. A poll needs 2–6 options with unique ids (else refused, nothing
posted; without `supports.poll` it goes as numbered text when the chat-messages store is wired, else `channel_error`); `delivered` carries `messageId` and `cardMessageId` only when the channel reports them, except
that a poll or card sent as text carries `cardMessageId` (`card:<cardId>` when the channel reports no id; a blank or
over-512-character id is dropped). `app_not_installed`
and `blocked` come back unchanged and are not retried.
*Source: ADR 0022; ADR 0134.*
Tested by: `test/ownBotSend.test.ts` › refuses with no_identity and never falls back to the default bot · resolves mentions to the channel user reference (Entra object id) · refuses an invalid poll and posts nothing

## Engine turns (`agentTurn@2`)

<a id="fac-35"></a>**FAC-35** — Only the engine plugin, only for a moderator whose blueprint adds `agent_turn` and that
is granted the engine (else `not_bound`). The turn runs through the agent's ordinary `ChatAgent` bundle (neutrality block,
model policy, Privacy Shield, receipts, fact check); `engineContext` becomes the turn's `extraSystemHint` (below the
identity, masked); the result is text, nothing is posted. Every turn is an authorized action under an execution scope of
the process; with `inboundEventId` the kernel reads the stored event of exactly that process and its author is the caller.
History per `sessionKey` is in memory, 20 turns; `AGENT_TURN_MAX_PER_MINUTE` (default 60; 0 = no ceiling) bounds the rate. `getProfile`
gives display name, language (`agent_identities.language`, else the installation's), own-bot channel types and blueprint
settings.
*Source: ADR 0022; ADR 0023 item 2.*
Tested by: `test/agentTurnService.test.ts`, `test/scopedAgentTurn.test.ts` › authorizes before any model call, counts helper and guard calls, and returns what was not used

## Readiness and session capabilities

<a id="fac-36"></a>**FAC-36** — One readiness and one meeting-source provider per channel type, owned by the registering
channel plugin and dropped on its deactivation. `channelReadiness.check` asks with the agent's own bot: no bot
`no_identity`, no provider `unsupported_chat` (not ready), a throwing provider `graph_error`; the report also decides
`not_ready` on subscribe. `repairConsent` passes through (`upgraded`, `not_needed`, `failed`); without a provider method
`failed` / `unsupported`. `sessionCapabilities.getSnapshot` reads the meeting source's snapshot or the chat baseline on
demand. Pushes (`emitSessionCapabilities`, `emitSessionEvent`: `session_started`, `session_ended`, `participant_joined`,
`participant_left`) reach only the engine whose agent subscribed the chat; duplicate session events from several bots are dropped
through a bounded in-memory set, snapshots are not deduplicated; nothing is stored. These services serve only a moderator bound to the calling engine; any other caller of `getSnapshot` gets the chat baseline.
*Source: ADR 0022; ADR 0026.*
