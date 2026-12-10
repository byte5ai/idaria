# Facilitators — rules

**Code:** kernel: `…/harness-orchestrator/src/registry/archetype.ts`, `…/registry/facilitatorNeutrality.ts`,
`…/src/workingModeIdentity.ts`, `…/src/facilitatorAgent.ts`, `middleware/src/services/facilitatorContract.ts`,
`middleware/src/services/workingModeContract.ts`, `middleware/src/execution`, `middleware/src/channels/linkRequestRouter.ts`,
`middleware/src/channels/conversationMessages`; plugin: `byte5ai/idaria-agent-facilitator` (engine,
tables, methods, outbox, acceptance matrix)
**Decisions:** [ADR-0022](../adr/0022-native-facilitators-as-an-archetype-plugin.md) native facilitators,
[ADR-0015](../adr/0015-agent-archetypes-and-archetype-plugins.md) agent archetypes

## Archetype and omissions

<a id="fac-1"></a>**FAC-1** — The facilitator is the archetype `facilitator`, whose engine is the
archetype plugin `idaria-agent-facilitator` (manifest kind `archetype`); it is neither a kernel
engine nor a mode of a standard agent. The kernel owns the archetype registry, `agents.archetype`,
the enforced omissions, the neutrality block and persona bounds, stored inbound message events and
process-bound reads, delivery of every group message of an active facilitation, posting and direct
messages as the facilitator's own identity (`no_identity` instead of another bot; allowed targets per
scope), every model turn (`agentTurn`) and the execution authorization of every action, and the
readiness and session-capability registries. The plugin owns its tables, lifecycle, contributions,
decision methods, scheduler and outbox, transparency, process, visibility, retention, quotas,
sessions and the media-adaptive playbook. Free/busy, invitations and protocol mail run in the plugin
with the Microsoft 365 connector under kernel-issued scoped grants.
*Source: ADR 0022.*

<a id="fac-2"></a>**FAC-2** — Omitted for a facilitator and enforced by the kernel at write time and in
wiring: business capabilities (plugin and tool grants), acting for a user, general memory across
facilitations, assistance outside a facilitation, consulting or being consulted, agent-to-agent,
sub-agents, the default-agent role, channel binding and identity switching, the fast lane, private
channels to the initiator the group does not know about. Working modes are not omitted
(`persona_skill` stays in the vocabulary for other archetypes).
*Source: ADR 0022; ADR 0023 item 1.*

<a id="fac-3"></a>**FAC-3** — A facilitator needs its own channel identity, never another bot. The
neutrality contract is the last section of every facilitator prompt and cannot be removed by identity,
instructions or persona: no opinion on content, never votes or weights, names who is missing only
neutrally, discloses report targets, stops on the group's "stop". Persona axes stay within the
kernel's bounds (sarcasm ≤ 20, drama ≤ 30, humor ≤ 60, risk tolerance ≤ 60, warmth ≥ 30, mirrored in
the operator UI); bounds declared by a descriptor are not built, so no plugin loosens them. Operator
instructions are checked against the neutrality contract at save (`422
facilitator_contract_violation`).
*Source: ADR 0022 (OD-F1); ADR 0023 item 4.*

<a id="fac-4"></a>**FAC-4** — For every agent whose archetype is not `standard`, `POST
/builder/agents/:slug/persona-skills` refuses with `422 facilitator_contract_violation` and findings per
rule: `identity_replacement` (identity fields such as `persona`, `identity`, `speaker`,
`display_name`, `avatar` in the frontmatter or the request; a new name, a persona or speaking as
someone else in description or body, English and German, a deterministic pattern list in
`workingModeIdentity.ts`); for a facilitator the neutrality contract; `working_mode_tools` for a skill
with `requires_tools` when the archetype omits tool grants. Hydration leaves skill-bound tools out;
`PATCH /builder/skills/:id` on a skill held as a working mode runs the same checks for every such agent;
the build checks again and leaves such a mode out. The router picks at most one mode per turn,
beneath the identity; the neutrality block stays above the mode. Accepted by the owner: a paraphrase
can pass the pattern list.
*Source: ADR 0023 item 1.*

<a id="fac-5"></a>**FAC-5** — An archetype descriptor may declare `agent_settings` (manifest
`archetype.agent_settings`) of type `enum` or `number_list` with en/de labels; an unknown type refuses
the manifest. Values are stored in `agents.archetype_settings`, validated through `GET|PUT
/api/v1/operator/agents/:slug/archetype-settings`, audited `agent.archetype_settings_change`, and
handed to the plugin as `AgentProfile.archetypeSettings`. An unset field means the plugin's instance
setting; numbers are bounded at 10,000; a value the descriptor no longer declares is not passed; a
save reloads the registry. The facilitator declares `default_decision_method`,
`default_prioritisation_method`, `ranked_points` and `reminder_offsets_hours`; the engine overlays them
at setup and stores what it started with; a facilitation can still agree its own.
*Source: ADR 0023 item 2.*

<a id="fac-6"></a>**FAC-6** — The agent list carries `own_identity_channels` (channel types the kernel
routes an own identity of the agent on). The operator UI calls a facilitator ready when the engine is
usable and attached and it has an own identity on at least one channel, naming those channels; Teams
provisioning states appear only as the reason when no channel is ready. Readiness in one
conversation stays the engine's start check against the kernel's readiness and `no_identity`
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
passed by the facilitator wrapper to the private-message router and reaches the plugin as
`PrivateMessageRequest.replyToMessageId`. The plugin binds a reply to the private message it sent
that person: "done" completes that reminder's action item; "stop" ends only that facilitation's
follow-up and only in reply to a reminder; "status" answers for that facilitation; a private "stop"
without a reference is not taken. Without a reference, ambiguity gets one stateless question whose
choices are item number plus a letter per facilitation in start order (`1a`, `1b`). Accepted: until
channel adapters fill the field the lettered question is the path, and letters can shift if a person
leaves a facilitation between question and answer.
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
facilitation's unit of work; no answer is `unknown`); anything but `complete` holds the decision, the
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
objection and stays open for moderation with one. With several processes of one facilitator in a
conversation, an unreferenced state change gets exactly one question, asked by one process only (the
running one, else the one the message reached), and changes nothing; a reply to one process's message
decides; "stop" in follow-up ends only that follow-up. A change proposal never reopens a closed step:
the accepted change adds a linked step (`repeats_step_id`) with fresh contributions, opened at once (an
open step goes back to pending and resumes after it); old decisions and derived action items become
`pending_repeat`, their owners are told, and they are replaced when the repeat closes.
*Source: ADR 0025.*

<a id="fac-15"></a>**FAC-15** — `following_up` and `ended` are derived from `followup_state` and
`ended_at`, not stored phases; `phase` is the moderation lifecycle up to `closed`/`aborted` with one
live facilitation per conversation.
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
the report where possible, the operator a log line and an event. A stop after `concluding` closes with
`close_reason = stopped`, ends open windows and re-delivers the frozen result as version 2 without a
consent request, marked `not_confirmed (stopped)` or `published`; no abort report, no follow-up, no
follow-up invitation; an operator terminate there is a stop; only the kernel ending the process aborts. An abort opens its own closing and dispatches its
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
later of retention end and the end of every open closing and scope; the facilitations view shows that
effective deletion time. `facilitator_limits` gives single
facilitators their own limits; the instance limit applies to all together.
*Source: ADR 0022 (OD-F4); ADR 0024.*

## Sessions

<a id="fac-20"></a>**FAC-20** — The kernel holds the state of a `session` reservation (`scheduled`, `live`,
`confirming`, `closed`, `cancelled`) via `executionAuthorization.setSessionState`; `live` only after it
checks the conversation's readiness for every message itself. Read table: `scheduled` → addressed,
`live`/`confirming` → all, `closed`/`cancelled` → none; the reservation is released at
`closed`/`cancelled`. A released session conversation takes messages only from a `closing` scope; in
`confirming` the kernel admits consent, status, stop, essential and protocol messages, and also
readiness and roster checks. Known deviation: see [#2784](https://github.com/byte5ai/idaria/issues/2784).
*Source: ADR 0026.*

<a id="fac-21"></a>**FAC-21** — A mention in a conversation no process of the agent reads goes to the
archetype plugin as a typed `LinkRequest` (`conversationMessages@2.onLinkRequest`), not stored and
without read access (router timeout 20 s, request valid 60 minutes). A session conversation is reserved
only with such a request from exactly that conversation (`reserveConversation({ linkRequestId })`),
atomically with its scope targets; the kernel guarantees the request was made there by the stated
author. The kernel answers the link turn with the plugin's short answer; the model never improvises
it. A process takes back its own home conversation after losing the reservation without a link
request, never after an operator released it. Superseded revisions are marked on every read path
(`superseded`, `latestRevision`). The plugin decides who may link, which facilitation and session,
confirmations, readiness, participants and guest status.
*Source: ADR 0026.*

<a id="fac-22"></a>**FAC-22** — Each session closes bindingly as closing event `session:<id>`, with
`confirming` only where method or definition of done require it; an ad-hoc meeting nobody scheduled or
linked ends silently. The session confirmation window survives the facilitation's close; a stop or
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
session's capability snapshot and uses `transcription@1`; facilitator and kernel contract do not change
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
(`conversationMessages`, `agentTurn`, execution authorization, scoped grants), versioned in
`@idaria/plugin-api`; no Teams test tenant.
*Source: ADR 0022.*

## Facilitations and workflows

<a id="fac-27"></a>**FAC-27** — Facilitations do not run as ephemeral Conductor workflows; they are facilitator-plugin
processes under execution scopes (the Conductor's patterns hold only `discussion.json`).
*Source: ADR 0129; ADR 0022.*
