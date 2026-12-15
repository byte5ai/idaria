# Moderators — rules

<!-- Part 1 of the moderators spec; facilitators-kernel-agent.md holds the kernel side. -->

**Code:** kernel: `…/harness-agent-runtime/src/registry/blueprint.ts`, `…/registry/moderatorNeutrality.ts`,
`…/src/workingModeIdentity.ts`, `…/src/moderatorAgent.ts`, `kernel/src/services/moderatorContract.ts`,
`kernel/src/services/workingModeContract.ts`, `kernel/src/execution`, `kernel/src/channels/linkRequestRouter.ts`,
`kernel/src/channels/chatMessages`; plugin: `byte5ai/idaria-agent-facilitator` (engine,
tables, methods, outbox, acceptance matrix)
**Decisions:** [ADR-0022](../adr/0022-native-facilitators-as-an-archetype-plugin.md) native moderators,
[ADR-0015](../adr/0015-agent-archetypes-and-archetype-plugins.md) agent blueprints,
[ADR-0467](../adr/0467-the-code-says-moderator-and-moderation.md) moderator and moderation in code

## Blueprint and omissions

<a id="fac-1"></a>**FAC-1** — The moderator is the blueprint `moderator`, whose engine is the
blueprint plugin `idaria-agent-facilitator` (manifest kind `blueprint`); it is neither a kernel
engine nor a mode of a standard agent. The kernel owns the blueprint registry, `agents.blueprint`,
the enforced omissions, the neutrality block and personality bounds, stored inbound message events and
process-bound reads, delivery of every group message of an active moderation, posting and direct
messages as the moderator's own bot (`no_identity` instead of another bot; allowed targets per
scope), every model turn (`agentTurn`) and the execution authorization of every action, and the
readiness and session-capability registries. The plugin owns its tables, lifecycle, contributions,
decision methods, scheduler and outbox, transparency, process, visibility, retention, quotas,
sessions and the media-adaptive playbook. Free/busy, invitations and protocol mail run in the plugin
with the Microsoft 365 integration under kernel-issued scoped grants.
*Source: ADR 0022.*

<a id="fac-2"></a>**FAC-2** — Omitted for a moderator and enforced by the kernel at write time and in
wiring: business capabilities (plugin and tool grants), acting for a user, general memory across
moderations, assistance outside a moderation, consulting or being consulted, agent-to-agent,
helpers, the default-agent job, channel binding and identity switching, the fast lane, private
channels to the initiator the group does not know about. Working modes are not omitted
(`working_mode` stays in the vocabulary for other blueprints).
*Source: ADR 0022; ADR 0023 item 1.*

<a id="fac-3"></a>**FAC-3** — A moderator needs its own bot, never another bot. The
neutrality contract is the last section of every moderator prompt and cannot be removed by identity,
instructions or personality: no opinion on content, never votes or weights, names who is missing only
neutrally, discloses report targets, stops on the group's "stop". Personality axes stay within the
kernel's bounds (sarcasm ≤ 20, drama ≤ 30, humor ≤ 60, risk tolerance ≤ 60, warmth ≥ 30, mirrored in
idaria Admin); bounds declared by a descriptor are not built, so no plugin loosens them. Administrator
instructions are checked against the neutrality contract at save (`422
moderator_contract_violation`).
*Source: ADR 0022 (OD-F1); ADR 0023 item 4.*

<a id="fac-4"></a>**FAC-4** — For every agent whose blueprint is not `standard`, `POST
/builder/agents/:slug/working-modes` refuses with `422 moderator_contract_violation` and findings per
rule: `identity_replacement` (identity fields such as `persona`, `personality`, `identity`, `speaker`,
`display_name`, `avatar` in the frontmatter or the request; a new name, a persona or speaking as
someone else in description or body, English and German, a deterministic pattern list in
`workingModeIdentity.ts`); for a moderator the neutrality contract; `working_mode_tools` for a skill
with `requires_tools` when the blueprint omits tool grants. Hydration leaves skill-bound tools out;
`PATCH /builder/skills/:id` on a skill held as a working mode runs the same checks for every such agent;
the build checks again and leaves such a mode out. The router picks at most one mode per turn,
beneath the identity; the neutrality block stays above the mode. Accepted by the owner: a paraphrase
can pass the pattern list.
*Source: ADR 0023 item 1.*

<a id="fac-5"></a>**FAC-5** — A blueprint descriptor may declare `agent_settings` (manifest
`blueprint.agent_settings`) of type `enum` or `number_list` with en/de labels; an unknown type refuses
the manifest. Values are stored in `agents.blueprint_settings`, validated through `GET|PUT
/api/v1/admin/agents/:slug/blueprint-settings`, audited `agent.blueprint_settings_change`, and
handed to the plugin as `AgentProfile.blueprintSettings`. An unset field means the plugin's instance
setting; numbers are bounded at 10,000; a value the descriptor no longer declares is not passed; a
save reloads the registry. The moderator declares `default_decision_method`,
`default_prioritisation_method`, `ranked_points` and `reminder_offsets_hours`; the engine overlays them
at setup and stores what it started with; a moderation can still agree its own.
*Source: ADR 0023 item 2.*

<a id="fac-6"></a>**FAC-6** — The agent list carries `own_bot_channels` (channel types the kernel
routes a bot of the agent on). idaria Admin calls a moderator ready when the engine is
usable and attached and it has a bot on at least one channel, naming those channels; Teams
provisioning states appear only as the reason when no channel is ready. Readiness in one
chat stays the engine's start check against the kernel's readiness and `no_identity`
answers.
*Source: ADR 0023 item 3.*

## Execution scopes

<a id="fac-7"></a>**FAC-7** — Five execution scopes, `configuring`, `active`, `closing`, `scheduling`,
`follow_up`, each with its own deadline, budget and allowed targets. An expired scope never reopens
moderation; only the bounded deadline wait extends a passed `active` scope.
*Source: ADR 0022.*

<a id="fac-8"></a>**FAC-8** — `openScope` takes `eventAt` for `closing` scopes only: the absolute limit
is `eventAt + 30 days`; an event more than one minute in the future is `invalid_request`; an event
whose limit has passed is `limit_exceeded`; an earlier event only shortens the limit; without
`eventAt` the event is now; `eventAt` on another scope is `invalid_request`. A `closing` scope
authorizes only `CLOSING_SCOPE_PURPOSES`: `essential_message`, `protocol_dispatch`, `consent`,
`status`, `stop`, `invitation`, `readiness_check`, `roster_check`, and `other` for a `check`;
`moderation`, `handshake`, `link`, `reminder` are `purpose_not_allowed`, model turns included.
*Source: ADR 0030.*

<a id="fac-9"></a>**FAC-9** — The deadline wait of an `active` scope needs an open `closing` scope of the
same process (else `scope_order`), never passes the latest absolute limit of those closings
(`limit_exceeded`) and never exceeds 30 days; once they ended, `authorize` on the waiting scope is
`deadline_passed` and the wait cannot be extended again. The parts of a closing (waiting, delivery,
confirmation, dispatch) and their 7-day limits, which closing belongs to which session, and when the
scheduling scope ends at a stop stay in the plugin. The plugin opens closing scopes with `eventAt`,
opens a session's closing scope before asking for the wait, and names purposes precisely (consent
hints as `consent`, late acceptance as `status`). Accepted: the kernel guards against late opening,
not against a plugin that omits `eventAt`; a plugin that misnames purposes is refused.
*Source: ADR 0030.*

## Private replies

<a id="fac-10"></a>**FAC-10** — Private replies carry their reference: `TurnOrigin.replyToMessageId` is
passed by the moderator wrapper to the private-message router and reaches the plugin as
`PrivateMessageRequest.replyToMessageId`. The plugin binds a reply to the private message it sent
that person: "done" completes that reminder's action item; "stop" ends only that moderation's
follow-up and only in reply to a reminder; "status" answers for that moderation; a private "stop"
without a reference is not taken. Without a reference, ambiguity gets one stateless question whose
choices are item number plus a letter per moderation in start order (`1a`, `1b`). Accepted: until
channel adapters fill the field the lettered question is the path, and letters can shift if a person
leaves a moderation between question and answer.
*Source: ADR 0030.*

## Contributions and decisions

<a id="fac-11"></a>**FAC-11** — Decision methods count deterministically; the model never counts votes.
v1 has one tie rule: a runoff among the tied options (window default 12 h, never past the deadline).
The group, not the initiator, changes the definition of done or the method, by consent. Private
reminders by direct message are allowed where the channel allows.
*Source: ADR 0022 (OD-F2, OD-F3); ADR 0025.*

<a id="fac-12"></a>**FAC-12** — `facilitations.electorate_source` is fixed at start from a fresh roster
query: `platform_roster` when `complete` with at least one person, else `declared_list`. Before every
automatic completeness or consent decision the roster is asked fresh (call bounded to 5 s inside the
moderation's unit of work; no answer is `unknown`); anything but `complete` holds the decision, the
group is told once, and it is retried with the next contribution or reminder, a held proposal hourly
until the deadline, where it fails; a `complete` answer updates joins and leaves. A list the initiator
named from a complete roster stays authoritative: departures are taken over, additions never. Only a
roster that is not `complete` holds a consent window; "everybody contributed/agreed" needs every
waited-for name matched. Declared lists know sources `declared`, `named`, `posted`; nobody is removed
by others; source `posted` means "wrote here, welcomed"; without declared names there is no
"everybody", votes are evaluated at the deadline, and a person who writes takes part without a welcome.
Accepted: one bounded platform call per automatic decision.
*Source: ADR 0025.*

<a id="fac-13"></a>**FAC-13** — Recording is quiet: a contribution in the announced format gets the
`acknowledge` reaction only where the channel declares `reactions`, else no output; confirmations,
edits and deletions are quiet; a free-text reading keeps its one confirmation question and a declined
reading its one-line answer; a failed reaction changes nothing. A contribution is keyed by message
and `part_index`; a new revision before the step closes supersedes all parts; an edit after the step
closed is recorded as a late change only. `facilitation_record_contribution` parses the stored
original first and refuses a differing tool-call ballot, a ballot for invalid text, or a revision that
is not the latest. Accepted: one more action per contribution on the scope's budget.
*Source: ADR 0025; ADR 0027.*

<a id="fac-14"></a>**FAC-14** — Imports on behalf of others are `pending_import` for the named person
(with importer and origin) and count only after that person confirms in their own message; a name
matching several participants is refused with the full names. Full early agreement ends no proposal or
consent window; consent can be withdrawn until the window ends; a consent step has its own window
(default `changeWindowHours`, never past the deadline); at its end it closes without a standing
objection and stays open for moderation with one. With several processes of one moderator in a
chat, an unreferenced state change gets exactly one question, asked by one process only (the
running one, else the one the message reached), and changes nothing; a reply to one process's message
decides; "stop" in follow-up ends only that follow-up. A change proposal never reopens a closed step:
the accepted change adds a linked step (`repeats_step_id`) with fresh contributions, opened at once (an
open step goes back to pending and resumes after it); old decisions and derived action items become
`pending_repeat`, their owners are told, and they are replaced when the repeat closes.
*Source: ADR 0025.*

<a id="fac-15"></a>**FAC-15** — `following_up` and `ended` are derived from `followup_state` and
`ended_at`, not stored phases; `phase` is the moderation lifecycle up to `closed`/`aborted` with one
live moderation per chat.
*Source: ADR 0025.*

## Closing, result and retention

<a id="fac-16"></a>**FAC-16** — One `closings` row per closing event (`result`, `abort`,
`session:<id>`) with a frozen document and `document_version`, its part (`waiting`, `delivery`,
`confirmation`, `dispatch`, `done`), limits, result status (`published`, `confirmed`, `not_confirmed`
with reason `objection`, `electorate_unverified`, `not_delivered` or `stopped`, `aborted`) and
delivery status. Outbox rows of closing documents carry `closing_id` and `document_version` and are
dropped only by their closing's limits (absolute 30 days; delivery and dispatch 7 days each, dispatch
counted from the protocol becoming final).
*Source: ADR 0024.*

<a id="fac-17"></a>**FAC-17** — Confirmation is needed only for a free-text definition of done closed on
request with more than one participant; otherwise the result is `published`. The window
(`final_confirm_window_hours`, default 24, at most 72) starts when delivery is confirmed and is
decided at its end: a standing objection → `not_confirmed (objection)`; else the electorate is verified
fresh, retried hourly for at most 24 h, else `not_confirmed (electorate_unverified)`. Only consent,
status and stop are taken in `concluding`. A failed delivery closes `closed` (not `aborted`) with
delivery `not delivered` and result `published` or `not_confirmed (not_delivered)`; the initiator gets
the report where possible, the administrator a log line and an event. A stop after `concluding` closes with
`close_reason = stopped`, ends open windows and re-delivers the frozen result as version 2 without a
consent request, marked `not_confirmed (stopped)` or `published`; no abort report, no follow-up, no
follow-up invitation; an administrator terminate there is a stop; only the kernel ending the process aborts. An abort opens its own closing and dispatches its
protocol, listing invitations already sent. Accepted: a free-text close stays `concluding` for the
window, and an objection closes it `not_confirmed` instead of reopening it.
*Source: ADR 0024.*

<a id="fac-18"></a>**FAC-18** — Status in the group gives counts only; a private request by a home
participant gets names; after the close contributors are named. A nomination its owner has not
accepted at the freeze is an open point, never an action item; a later "yes" bound to the nomination
is answered once. Stakeholder protocols are built from
labelled parts (`protocol`, `talk`, `contribution`) with disclosure per stakeholder `full`, `existence`
(default) or `none`, set when the group confirms the stakeholder: `full` gets protocol and talk, others
the protocol; contributions never; a note on withheld parts from `existence` up; one mail per
stakeholder, also without `protocol_mail_enabled`.
*Source: ADR 0024.*

<a id="fac-19"></a>**FAC-19** — Follow-up ends at the earlier of the last due date plus
`followup_grace_days` (7) and `followup_horizon_days` (90) after `closed`; later due dates are refused.
Retention is an instance setting, default 90 days, counted from `ended_at`; deletion happens at the
later of retention end and the end of every open closing and scope; the moderations view shows that
effective deletion time. `facilitator_limits` gives single
moderators their own limits; the instance limit applies to all together.
*Source: ADR 0022 (OD-F4); ADR 0024.*

## Sessions

<a id="fac-20"></a>**FAC-20** — The kernel holds the state of a `session` reservation (`scheduled`, `live`,
`confirming`, `closed`, `cancelled`) via `executionAuthorization.setSessionState`; `live` only after it
checks the chat's readiness for every message itself. Read table: `scheduled` → addressed,
`live`/`confirming` → all, `closed`/`cancelled` → none; the reservation is released at
`closed`/`cancelled`. A released session chat takes messages only from a `closing` scope; in
`confirming` the kernel admits consent, status, stop, essential and protocol messages, and also the purposes
`readiness_check` and `roster_check`: the kernel's checks send nothing, but a send labelled with either purpose is
admitted too.
*Source: ADR 0026.*

<a id="fac-21"></a>**FAC-21** — A mention in a chat no process of the agent reads goes to the
blueprint plugin as a typed `LinkRequest` (`chatMessages@2.onLinkRequest`), not stored and
without read access (router timeout 20 s, request valid 60 minutes). A session chat is reserved
only with such a request from exactly that chat (`reserveChat({ linkRequestId })`),
atomically with its scope targets; the kernel guarantees the request was made there by the stated
author. The kernel answers the link turn with the plugin's short answer; the model never improvises
it. A process takes back its own home chat after losing the reservation without a link
request, never after an administrator released it. Superseded revisions are marked on every read path
(`superseded`, `latestRevision`). The plugin decides who may link, which moderation and session,
confirmations, readiness, participants and guest status.
*Source: ADR 0026.*

<a id="fac-22"></a>**FAC-22** — Each session closes bindingly as closing event `session:<id>`, with
`confirming` only where method or definition of done require it; an ad-hoc meeting nobody scheduled or
linked ends silently. The session confirmation window survives the moderation's close; a stop or
abort ends it at once with `not_confirmed (stopped)` and re-sends the document without a consent
request. A linked session fixes its member-list source when linked; its members include home
participants who are in the chat. A step inside a live session may declare the session's participants
its electorate before any contribution; then they alone count, guests included, and people only at home
are not eligible. Session-only participants never count for home steps; leaving the meeting chat ends
only the session membership; before an automatic decision of a session step the session roster is asked
fresh. Media consent is asked and decided in the session's chat; anyone there, a guest too, can object
or stop listening.
*Source: ADR 0026.*

<a id="fac-23"></a>**FAC-23** — Spoken contributions come from any source that delivers transcribed
speech (`transcript_segment`): a participant-bound source makes that principal the author, counting
only after they confirm exactly that revision; a shared source is unattributed and adoption is
recorded "adopted from the transcript". Speaker recognition never sets authorship;
`facilitation_record_spoken` does not exist. An audio source declares `transcribed_speech` in the
session's capability snapshot and uses `transcription@1`; moderator and kernel contract do not change
for it. Accepted: no channel produces such segments yet, so live meetings run through chat, cards and
channel transcripts.
*Source: ADR 0026; ADR 0031.*

## Acceptance

<a id="fac-24"></a>**FAC-24** — A criterion of spec B §9 counts only with a test that goes red when the
behaviour breaks; skipped is not passed. One matrix, `docs/acceptance-matrix.md` in the plugin
repository, maps criteria 1–64 to plugin tests and, across boundaries, to kernel (`idaria:`) and Teams
(`teams:`) tests; plugin tests run end to end on the fake kernel with simulated transports, a fake
clock and real Postgres. Criteria 23–28 are green only when the plugin and kernel suites both are.
`scripts/check-acceptance-matrix.mjs` fails on a missing or doubled row, a row without plugin test, a
vanished test title or file, a TODO row, or a criterion-named test missing from its row. Renaming a
kernel test the matrix cites updates the matrix. Gaps are fixed in the plugin with a test, not waived.
*Source: ADR 0029.*

<a id="fac-25"></a>**FAC-25** — The plugin's CI runs typecheck, build, the matrix check and the whole
suite on a throwaway Postgres (`FACILITATOR_TEST_REQUIRE_PG=1` fails skipped database tests), against
the published `@idaria/plugin-api` it pins; a breaking contract change reaches it on a dependency bump.
A live run with real Slack, Discord and Telegram bots is part of the release checklist; Teams contract
tests run on the simulated transport in the Teams channel plugin plus a manual checklist on a real
instance. Known deviation: see [#2785](https://github.com/byte5ai/idaria/issues/2785).
*Source: ADR 0029; ADR 0023; ADR 0405.*

<a id="fac-26"></a>**FAC-26** — Accepted by the owner: a large kernel–plugin contract surface
(`chatMessages`, `agentTurn`, execution authorization, scoped grants), versioned in
`@idaria/plugin-api`; no Teams test tenant.
*Source: ADR 0022.*

## Moderations and workflows

<a id="fac-27"></a>**FAC-27** — Moderations do not run as ephemeral Conductor workflows; they are moderator-plugin
processes under execution scopes (the Conductor's patterns hold only `discussion.json`).
*Source: ADR 0129; ADR 0022.*

## Code names

<a id="fac-28"></a>**FAC-28** — The code says moderator and moderation. The blueprint id and `AgentProfile.kind`
are `moderator`; the process is a moderation: `MODERATION_ENGINE_CAPABILITY` (`moderationEngine@1`), the follow-up
service `moderation.followup` (`FollowupGrant.moderationId`, refusal `not_moderator`), the trigger `context_kind`
`moderation`, the decoration `moderation_poll`, the route `…/agents/moderation-engine`, the kernel service
`moderatorChats@1`, the code `moderator_contract_violation`. "A moderation" is the whole process; the
`ExecutionPurpose` value `moderation` is one of its purposes and did not change. Core migration
`0156_moderator_moderation.sql` moves the registry row `facilitator` to `moderator` keeping its `source`, with every
agent and tombstone (the immutability trigger is dropped and re-created around the update), renames
`agent_default_entries_refuse_moderator()` with its trigger and the raised constraint name
`default_agent_not_moderator`, rewrites `context_kind` in `agent_triggers` and `agent_trigger_context_activity` with
the CHECK, and replaces the three sentences of the neutrality contract in `agent_identities.composed_prompt` and
`composed_prompts`, so a stored prompt carries the contract once. The former blueprint id is refused by name and
never read as the new one: in a manifest and an agent template ([PLG-132](plugin-platform.md#plg-132)) and in the
body of `POST /api/v1/admin/agents`; the refusals cite ADR 0456. Frozen: the plugin id `@idaria/agent-facilitator`
with its schema `plg_idaria_agent_facilitator`, its roles, configuration, grants and its key in
`MINIMUM_STARTABLE_VERSIONS`; the audit action `conductor.facilitation_terminate`; the function names of applied
migrations in `kernelSqlRelations.ts`; `specs/2043-native-facilitators/`. The names of tables and functions inside
the plugin's schema are the plugin's. Not the moderator: the role nouns the Privacy Shield recognises, and the
matchers of `workingModeIdentity.ts` (an administrator may still write "facilitator"). Accepted: no rollback across
the migration. Tests: `moderatorVocabularyGuard.test.ts` ("the engine plugin keeps its id, and with it its schema
and roles", "the audit action of the removed Conductor lens stays a known action"),
`blueprintModeratorRenameMigrations.pg.test.ts`, `retiredManifestNames.test.ts`.
*Source: ADR 0467.*
