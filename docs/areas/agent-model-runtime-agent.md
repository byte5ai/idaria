# Agent model — rules (selection, identity layer, helpers, admin routes, audience floor, triggers, routines)

<!-- Part 7 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `…/harness-agent-runtime/src/management/agentSelection.ts`, `…/src/identityGuard`,
`…/src/agentIdentityLayers.ts`, `…/src/workingModes.ts`, `…/src/tools/chatParticipantsTool.ts`,
`…/src/answerDetailsRecall.ts`, `…/src/registry/{helperRules,helperTools}.ts`, `…/src/helperReadableAnswer.ts`,
`…/src/audienceFloorProvider.ts`,
`…/src/memberBaselineGrantStore.ts`, `kernel/src/routes/adminAgents.ts`, `kernel/src/agents/agentReach.ts`,
`kernel/src/plugins/capabilityPlugins.ts`, `kernel/src/triggers`, `kernel/src/platform/systemNoticeOutbox.ts`,
`kernel/src/plugins/routines`, `kernel/src/conductor/groupMembership.ts`
**Decisions:** [ADR-0012](../adr/0012-agents-are-virtual-employees.md) agents are virtual employees,
[ADR-0013](../adr/0013-speaker-stamping-and-identity-guard.md) speaker and identity guard,
[ADR-0016](../adr/0016-least-privilege-and-the-agent-envelope.md) least privilege,
[ADR-0020](../adr/0020-proactive-agents-with-bounded-triggers.md) bounded triggers,
[ADR-0021](../adr/0021-deterministic-first-side-channels-and-uncluttered-answers.md) deterministic first,
[ADR-0485](../adr/0485-a-helpers-prose-answer-is-read-masked.md) a helper's answer under the Privacy Shield

## Selection and addressing

<a id="agt-156"></a>**AGT-156** — A selection is a row `agent_selections (channel_type, chat_key, principal,
agent_id)`, keyed by the turn's narrowest chat key (web chat `session:<id>`) and the sender's `user:<id>`. The
management layer handles `/agent <name>` (exact slug first, then display name, case-folded), `/agent` (clears) and
`/agents` (lists) without a model and answers with a `system` notice (`agent_selected`, `agent_selection_cleared`,
`agent_directory`, `agent_unknown`, `agent_not_available`, `agent_disabled`); only agents available to the sender in
that channel are selectable or listed, never a moderator; a refusal stores nothing. A tombstone's purge removes its
selections (`ON DELETE CASCADE`); a default entry naming it blocks the purge (`ON DELETE RESTRICT`).
*Source: ADR 0012 item 3.*

<a id="agt-157"></a>**AGT-157** — A channel turn naming `metadata.agentId` goes to exactly that agent through
`resolveAgent`, before any `dispatch_service` and with no model in front; a refusal is answered with the `system`
notice, a resolver without `resolveAgent` ends the turn with an error; it never falls through to another agent.
`ChatTurnInput.agentId` is set by the kernel after that check, never from metadata. `GET
/api/v1/agents/directory?channel=<type>` lists the agents the caller may use there.
*Source: ADR 0012 item 3.*

## Name

<a id="agt-190"></a>**AGT-190** — An agent has one name: the display name of its identity profile, else its registry
name (blank counts as unset). The speaker of its answers, its system prompt ("Dein Name ist …", the closing line of the
identity), the AI disclosure line, the `model_unavailable` notice, the speaker of a trigger firing, its own names for
the Privacy Shield and the colleague list other agents read all carry that name. `ai_disclosure_assistant_name` names
the assistant only where no registry agent speaks. A change of the name, in the profile or in the registry, rebuilds
the running agent (`identity_display_name`).
*Source: ADR 0013.*

Tested by: `test/buildForAgentIdentity.test.ts` › an agent without a display name introduces itself under its registry name · a display name wins over the registry name · the disclosure and the notices read the name the speaker shows · renaming an agent in the registry rebuilds it while it has no display name; `test/multiAgentIdentityName.test.ts` › an agent without a display name discloses under its registry name

## Identity guard

<a id="agt-158"></a>**AGT-158** — The deterministic layer settles without a model an introduction by one of the
agent's own names, matched as a whole name ("bin ich <Name>" counts like "ich bin <Name>"), and the AI disclosure
("Ich bin eine KI", "I'm an AI assistant"), unless the text from a first person near a human or machine word to the
end of the next sentence carries a negation or a word of the suspicious list (also "actually", "really", "wirklich",
whatever they qualify), or a capitalised word after an introduction phrase (only its first letter may be either case:
"Ich Bin Gerda" is none) is not an own name ("Ich bin KI."), or the text names a colleague, or the turn consulted one; then the judge decides
(none configured: `unavailable`), unless the deterministic layer
already blocks an explicit human claim ("I am a human", "ich bin kein Bot") or a colleague's identity or quote in it. The judge's verdict is the first word of its reply, markup aside; a reply that
does not open with PASS or BLOCK is no verdict and withholds the text as `unavailable`. The administrator log line of
an unavailable guard names the cause.
*Source: ADR 0013.*

## Identity layer, working modes, roster, answer details

<a id="agt-159"></a>**AGT-159** — `assembleAgentIdentity` builds every agent's identity section in this order: base
(platform `assistant_identity`, else `DEFAULT_AGENT_IDENTITY`), short description, name, identity rules, the
blueprint's role contract. Only non-empty `agent_identities.instructions` replace the base; personality, boundaries or
the sycophancy setting alone are appended after it. Per-family variants run through the same function. `GET`/`PUT
/api/v1/admin/agents/:slug/identity` answer `identity_prompt`, the built runtime's identity text plus language line
and answer-scope block (`null` while the agent is not built).
*Source: ADR 0012; ADR 0077.*

<a id="agt-160"></a>**AGT-160** — The working-mode router picks at most one mode per turn from `agent_working_modes`;
its classifier sees only name and description (the body loads after), runs inside the turn on
`modelRouting.classifierModel`, else the policy's primary, books usage as `working-mode-router`, and emits
`turn_working_mode` only for agents with modes. Without a mode the prompt is byte-identical.
*Source: ADR 0012 item 7; ADR 0021.*

<a id="agt-161"></a>**AGT-161** — `get_chat_participants` is advertised (tool list and prompt) only on a turn whose
channel wired a roster provider. Every miss answers `{ participants: [], reason, note }`, never an `Error:` string:
`no_roster_on_this_channel`, `roster_empty`, `roster_fetch_failed` (the raw error is logged, not returned).
*Source: ADR 0021.*

<a id="agt-162"></a>**AGT-162** — The kernel records `buildAnswerDetails` of each answer a person received, per agent
and chat (in memory, at most 1,000 chats), and hands it to that chat's next turn as a harness note in
`extraSystemHint`, inside the fast lane: statuses, counts, colleagues' names, helper count and turn id, never a value.
A withheld answer records nothing; a failed turn clears the entry; a fact-check retry appends its correction first.
*Source: ADR 0021.*

## Helpers

<a id="agt-163"></a>**AGT-163** — On save the Agent Builder answers `409 helper_refused` with `code`:
`helper_grant_not_held_by_agent` (an MCP tool grant needs the agent's own grant for the same server and tool; a native
one must pass `AgentRuntime.holdsNativeTool` when the agent has a built runtime, else it is saved and AGT-164 drops it
at run time), `helper_model_not_allowed` (with an explicit primary: the helper model
must be on the provider of the primary or fallback and of a class no stronger than the primary), `helper_name_collision`
(`ask_<name>` equal to a sibling helper's or one of the agent's tools). A helper without a model never inherits a
class stronger than the pinned primary.
*Source: ADR 0016; ADR 0462.*

<a id="agt-164"></a>**AGT-164** — At run time a grant the agent lacks is not materialised, and every helper tool call
re-checks the agent's live entry (`liveParent`): a revoked agent grant refuses the next call with a `ToolRefusalError`;
an agent that is gone refuses every call; deleting only the helper's own grant row applies with the rebuild. A helper
whose model breaks the policy keeps its tool, which refuses every call with the reason; colliding helpers are all left
out. Both show in the Agent Builder graph as `outOfService: { code: 'helper_model_not_allowed' | 'helper_name_conflict',
reason }`. `maxTokens`/`maxIterations` are capped by the agent's budget, usage books on the agent's turn, the
helper's prompt ends with `HELPER_CONTRACT` (no introduction, no name), runs are flagged `helper` in the trace and never
listed in `agentsConsulted`. No per-turn spend cap across helpers exists.
*Source: ADR 0016; ADR 0462.*
Tested by: `test/helperEnvelope.test.ts` › a native grant the agent lacks is not materialised, and a call to it does not run · revoking the agent grant after materialisation refuses the next helper call · an MCP grant held only by the helper is not materialised and never called

<a id="agt-186"></a>**AGT-186** — Only a call to a registered domain tool opens a run-trace invocation, on the streamed
and the non-streamed path. Any other tool the kernel does not run natively — the Privacy Shield's `v4_*` tools from
the turn's privacy handle, an unknown name — is the agent's own work: it is recorded as a plain tool call, shows no
helper row in the run graph and is never listed in `agentsConsulted`.
*Source: ADR 0016.*
Tested by: `test/agentRuntime/consultedOwnTools.test.ts` › runTurn: no invocation, a flat tool call, no agentsConsulted · chatStream: no invocation, a flat tool call, no agentsConsulted · a registered domain tool still opens an invocation
<a id="agt-187"></a>**AGT-187** — Under a Privacy Shield the agent's model reads a helper's prose answer masked, as
the lead reads a member's ([AGT-89](agent-model-teams.md#agt-89)): the answer as the helper's model wrote it behind the
same turn's shield, with the shield's free-text detectors replacing every hit irreversibly (`[masked:<type>]`). It is
interned whole when the text exceeds 12,000 characters, the shield cannot redact or misses one of its detectors, or the
text is no prose (a `_pending` directive, connect-prompt markup the dispatch did not mint). In the in-process dispatch a
helper that interned a dataset is bridged by reference and one that ran a bypassed tool passes raw; the `claude-cli`
loopback dispatch has neither, so it reads every helper answer this way. A top-level MCP grant and `consult` are no
helper, and a long-running helper's `_start`/`_status` tools are native tools whose results are interned: that helper
runs detached from the turn whose shield it ran under. No copy with the real values reaches the person, so the agent's
answer shows `[masked:<type>]` where it quotes a masked value. Accepted: a name the detectors miss reaches the agent's
model, as in a member's answer.
*Source: ADR 0485.*
Tested by: `test/agentRuntime/helperAnswerReadMasked.test.ts` › reaches the agent model as written, with the detector hits masked, not as a digest · MUTATION CHECK: is interned whole when the shield cannot vouch for the text · a plain tool result is still interned · keeps the unchanged paths: a bridged dataset, a bypassed helper, a top-level MCP grant · reaches the caller masked, as on the in-process dispatch · is interned whole when the shield cannot vouch for it, or the host names no helper · reads prose, never a kernel directive or connect-prompt markup

## Admin agent routes

<a id="agt-165"></a>**AGT-165** — `GET /api/v1/admin/agents/:slug/reach` answers `{ slug, systems[], connected_systems,
covers_every_system, broad, kernel_capabilities[], base_modules[], instance_default, inactive_grants[] }`; each system
`{ key: 'plugin:<id>'|'mcp:<id>', type, ref, name, read, write, declared, via[] }`. `connected_systems` counts every
installed capability plugin and enabled MCP server, granted or not; `systems` lists those the agent reaches through an
enabled plugin grant, an MCP tool grant of the agent or a helper, or a `plugin_mcp_grants` row of a held plugin. Read/write come from manifest `side_effects` and MCP
`readOnlyHint`; nothing declared counts as both, `declared: false`. `broad` = covers every connected system and there
are at least two; the reach check asks for confirmation when a grant makes an agent broad and when a broad agent becomes a default
(`default_agent`), whether or not its reach changes (the team check of
[AGT-85](agent-model-teams.md#agt-85) asks separately). `GET /api/v1/admin/agents` carries the same
object as `reach` (`null` when it cannot be computed). A failed audit write after a confirmed grant is logged; the
grant stays.
*Source: ADR 0016.*
Tested by: `test/agentReach.test.ts` › marks read and write per plugin from the manifest, conservatively when undeclared · marks MCP tools by readOnlyHint; an unannotated tool is a write, an unknown tool is anything · broad = every connected system, and at least two of them

<a id="agt-166"></a>**AGT-166** — Only capability plugins (kinds `integration`, `tool`, `skill`; never
`@idaria/orchestrator` or a reference-only plugin) are offered or granted: a new grant of anything else on `PUT|PATCH
/:slug/plugins` is `400 not_a_capability_plugin`; existing rows stay. `GET …/agents/plugin-catalog` marks each entry
`capability`. `GET …/agents/onboarding` answers `{ required, capabilities }`, `required` while no agent exists (preview
drafts left out); `POST …/onboarding/first-agent` (`{ name, description?, plugin_ids[], confirmBroadReach?,
confirmToken? }`, ids may be empty or `kernel:*`) creates it (201), else `409 onboarding_not_required`, `400
not_a_capability_plugin`, or the broad-reach refusal. Allowed besides capability plugins are `kernel:<capability>` ids and the blueprint plugin of the agent's own blueprint; the only automatic grant is the moderation engine to moderator agents.
*Source: ADR 0016.*

<a id="agt-167"></a>**AGT-167** — `GET /api/v1/admin/agents/:slug/template[?format=json|yaml]` exports the agent as one
`agent_templates` entry (blueprint, name, descriptions, instructions, language, personality, quality, verbosity,
enabled capability and `kernel:*` grant ids, `upload_ingest: off` when off); never plugin configuration, memory,
bindings, availability or avatar. Other formats `400 invalid_format`; an entry the manifest reader would refuse is
`409 template_export_invalid`.
*Source: ADR 0015; ADR 0016.*

<a id="agt-168"></a>**AGT-168** — `POST /api/v1/admin/agents` answers a malformed slug (`AGENT_SLUG_RE`) `400
invalid_body` and a taken one `409 slug_taken`; the prefix `builder-preview-` is reserved. On a preview draft slug every
method but GET, HEAD and DELETE is `409 preview_draft_agent`; drafts are left out of the list, onboarding and grant
offers, and consultation routes refuse them. `POST /:slug/drain` and `/:slug/kill` act on the web chats pinned to the
agent (drain drops the pin and keeps history, kill deletes the chat): unknown slug `404 not_found`, else `{ ok,
affected }`, audited `agent.sessions_<mode>`; the pin is server-owned.
*Source: ADR 0012; ADR 0146.*

## Availability groups

<a id="agt-169"></a>**AGT-169** — `PUT /:slug/availability` takes `user:<id>` (canonicalised) and `group:<key>` (case
kept). A group is answered from the Conductor's member snapshot, refreshed every 30 s and after each group change of
this process: a partial lookup counts as nobody, a failed refresh keeps the last snapshot, before the first refresh
nobody is in a group. Routing, selection and the routing tester read it. Groups count for availability only, never
for the default-agent table (`user:` or `null`) or readerships.
*Source: ADR 0012 item 4; ADR 0463.*

## Audience floor

<a id="agt-170"></a>**AGT-170** — The floor runs on `runTurn` and `chatStream`. Room kind (`audienceRoomFor`): no
channel and no owner (schedules, Conductor steps) = no floor; no channel, API, personal scope or `chatType: 'direct'` =
the turn owner only; otherwise the channel's roster, agent bots not counted; no roster in a group or an unresolvable
person refuses every tool with the reason. `AUDIENCE_BASELINE_GRANTS=member` (default) gives each resolved person
`tool:*` (bounded by the agent's own tools), `memory:recall`, `memory:recall:cross_scope`, `attachment:read`,
`privacy:field:personal`; denials under `/api/v1/admin/audience-grants/…/deny` beat it; works without Postgres. `none`
counts explicit grants only and refuses to boot without Postgres. `AUDIENCE_FLOOR_ENABLED=false` switches every guard
off and with it consultation.
*Source: ADR 0016 (G15).*
Tested by: `test/audienceFloorDefaultOn.test.ts` › turns the floor on with the member baseline when nothing is configured · keeps an explicit opt-out and the strict reading available · passes prohibitions through and does not swallow an unreadable grant table
Tested by: `test/audienceFloorProvider.test.ts`

## Triggers

<a id="agt-171"></a>**AGT-171** — The trigger tools are offered only on a turn with a person's routines principal, so
a trigger turn cannot set triggers. Refusals read `Error: (<code>) …`; `time`/`until` take an ISO time or a
duration. A firing whose answer is exactly `[[nothing]]` sends nothing. `TRIGGERS_ENABLED=false` stops every firing;
the worker ticks every `TRIGGER_TICK_MS` (default 15 s) and claims with `FOR UPDATE SKIP LOCKED`. `deliver_data` is not
tied to `TRIGGERS_ENABLED`.
*Source: ADR 0020.*

<a id="agt-172"></a>**AGT-172** — A trigger stores its creating turn's context key, room readers and label set
(`agent_triggers.labels` `{ contextKey, readers, labels }`; unreadable = unknown readers); the firing turn runs seeded
with them and is checked like a person's turn; a withheld answer is not sent and counts as a failure. `post` and
`deliver` are checked against the stored labels at creation (`Error: (discretion)`) and at send. At send the room's
readers are read fresh: always for an explicit target (unknown = withheld), for the trigger's own room where the
channel knows the roster completely, else the creation snapshot.
*Source: ADR 0019; ADR 0020.*
Tested by: `test/discretion/triggerTurnDiscretion.test.ts` › what was said in the room flows back to it; unseeded the room is unknown and it is refused · what only a narrower room may know is refused as a whole

<a id="agt-173"></a>**AGT-173** — Another chat is a target only through an administrator's recipient grant
(`agent_recipient_grants`; `GET|PUT /api/v1/admin/triggers/recipient-grants`, PUT body `{ agent_id, channel,
chat_id, delivery_ref?, label? }`, `DELETE …/recipient-grants/:id`, audited `trigger.recipient_grant` / `trigger.recipient_grant_revoke`; Teams takes the
shared bot's reference from `teams_chat_refs`, and a Teams body with a non-null `delivery_ref` is
`400 triggers.invalid_grant`). The agent names a target by grant id only; a model-built reference is
refused. The grant is checked at creation, before each firing and at send, and sending uses its current reference.
*Source: ADR 0020.*
Tested by: `test/recipientGrants.pg.test.ts` › without a grant the agent cannot name a target; list_triggers shows only its granted ones · criterion 24: an HR message granted into the sales chat is withheld at send time, as a whole

<a id="agt-174"></a>**AGT-174** — Delivery goes to the creating context or a granted target. Quiet hours and a rate limit
apply per recipient from `proactive_recipient_profiles`, else `PROACTIVE_QUIET_HOURS` (`22:00-07:00`) and
`PROACTIVE_MAX_PER_HOUR` (6); a firing in quiet hours is deferred before anything runs. Live meetings are exempt;
routines are exempt from quiet hours, not from the rate limit.
*Source: ADR 0020.*

<a id="agt-175"></a>**AGT-175** — Each routine and each active `agent_schedules` row has one trigger. A routine has
`routines.until`; its owner is asked three days before, `manage_routine renew` extends it, and it pauses at the
deadline. A schedule's trigger is headless (no recipient, no quiet hours), synced at boot, after Builder changes and
hourly; an expired schedule is disabled and renewed by `POST /api/v1/admin/agents/:slug/schedules/:id/renew`. Batch jobs
(`batchJobRegistry@1`) get one hourly trigger per job and agent (`context_kind 'memory'`).
*Source: ADR 0020.*

<a id="agt-176"></a>**AGT-176** — When an agent goes out of service each affected home chat gets one `system` notice
(`agent_disabled`, `agent_deleted`, `blueprint_plugin_removed`) in `ai_disclosure_locale`, written to
`system_notice_outbox` before the change (deduplicated per agent, kind and chat for 24 h) and sent through the channel's
shared bot, never the agent's own. Rows are claimed under a lease and marked sent only by the holder; a lost lease
spends an attempt, 5 attempts end `failed`; a channel not up yet defers without an attempt. The worker drains at boot
and every 60 s.
*Source: ADR 0012 item 5; ADR 0015.*
Tested by: `test/systemNoticeOutbox.pg.test.ts`

## Routines

<a id="agt-177"></a>**AGT-177** — One run per routine per process; pausing or deleting cancels it (`cancelled`), the
timeout floor is 30 s, and the abort reaches both in-process tool loops between iterations (not the CLI process). A
routine is bound to its agent by id: a slug now held by another agent, a disabled or deleted agent, or no agent means
no run (`routines.agent_unavailable`), never the default agent; end of service pauses the agent's routines, on the
admin routes in the transaction that disables or deletes the agent (the scheduler follows the commit; ADR 0482), so
a change that rolls back leaves them active. `POST
/api/v1/routines/:id/trigger` answers `409 routines.not_active`, `routines.run_in_progress` or
`routines.agent_unavailable`; `manage_routine run_now` applies the same checks and runs detached from the asking turn.
A cron fire on an inactive routine is skipped without a run record. A run whose answer is refused at the people egress
delivers the notice and is recorded `error` (`the answer was withheld by discretion…`), so it counts towards the
trigger's circuit breaker like a trigger's withheld firing ([AGT-172](#agt-172)).
*Source: ADR 0182; ADR 0243; ADR 0019.*
Tested by: `test/routineRunner.test.ts` › an answer refused at the people egress: the notice goes out and the run is recorded as failed
Tested by: `test/adminAgentsTransaction.test.ts` › PATCH disable: a failed audit row → 500, the agent stays enabled and its routines active · DELETE: a failed audit row → 500, the routines stay active
Tested by: `test/routineRunner.test.ts` › an agent's end of service inside a step: the scheduler follows the commit, a rolled-back step leaves the routines armed

<a id="agt-178"></a>**AGT-178** — The web sender exists only with Postgres. Its chat reference needs the turn's own
`sessionId` (`validateChatRef`). Before the agent turn and at delivery a chat the store does not hold throws
`ProactiveTargetGoneError` only when its deletion marker exists (ADR 0493); the routine is paused with a message in
`last_run_error`. A chat that is only missing (never stored, or lost with an in-memory store) fails the run and the
routine stays active. A delivery is text only: dropped attachments and
interactive elements are logged and noted on the `proactive` marker; an empty answer fails the run; `NO_REPLY` is
dropped and the run counts `ok`. Deliveries never enter the model's chat tail. `DELETE /api/chat/sessions/:id` on a
stored chat audits `chat.delete` (target `chat:<id>`, `after`: `kind`, `transcriptsPurged`, paused routines as
`routine:<id>`), best-effort after the delete.
*Source: ADR 0182; ADR 0244.*

<a id="agt-179"></a>**AGT-179** — `RoutineRunner` mutations take a required `RoutineActorScope` (`{ kind: 'channel-user',
tenant, userId }` | `{ kind: 'admin' }`); for a channel-user scope the SQL of pause, resume and delete binds `tenant`
and `user_id`, while trigger, manual run and renew compare the loaded row's `tenant` and `userId` in code (renew then updates by id);
a scoped miss raises the same `RoutineNotFoundError` as an absent id. `delete` unregisters the cron only after the scoped delete
removed a row. The smart-card handler scopes only by `actor`: an absent, blank or malformed actor is refused with
`RoutineActorRequiredError` before any read and counted by `refusedRoutineActionMetrics`. `{ kind: 'admin' }` has one
producer, `ADMIN_SCOPE` in `routes/routines.ts`, behind `requireAuth`.
*Source: #1025 (no ADR).*
Tested by: `test/routineScoping.test.ts` › pause reports not-found and leaves the foreign routine active · delete reports not_found and the foreign routine survives · the refusal does not disclose that the id exists
Tested by: `test/routineAdminScope.test.ts` › the administrator router is mounted behind requireAuth · no path under the administrator mount is exempt from the session gate
