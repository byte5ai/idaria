# Agent model — rules (workforce plans and broad-reach confirmation)

<!-- Part 5 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `kernel/src/workforce`, `kernel/src/routes/adminWorkforce.ts`,
`kernel/src/agents/broadReachGate.ts`, `kernel/src/agents/broadReachLock.ts`,
`kernel/src/agents/agentReach.ts`, `kernel/test/workforcePlan.test.ts`
**Decisions:** [ADR-0016](../adr/0016-least-privilege-and-the-agent-envelope.md) least privilege and
the envelope, [ADR-0384](../adr/0384-an-agent-may-lead-a-team-of-agents.md) teams of agents,
[ADR-0460](../adr/0460-a-skill-an-agent-works-by-is-a-working-mode-in-code-and-schema.md) working mode in
code, [ADR-0461](../adr/0461-how-an-agent-speaks-is-its-personality-in-code-and-schema.md) personality in
code, [ADR-0462](../adr/0462-the-code-says-helper.md) helper in code,
[ADR-0466](../adr/0466-an-agents-fixed-form-is-its-blueprint-in-code-schema-and-manifest.md) blueprint in code

## Broad-reach confirmation

<a id="agt-117"></a>**AGT-117** — The gate works out every check a request meets before it answers and
refuses with all of them: `409 broad_reach_confirmation_required` with `changes: [{ change, slug,
message, reach, lead?, members?, leads?, exposed?, target? }]`, always present, also for one check.
Order: `grant` or `default_agent` first, then the team check. The first check's fields also stay
flat on the body. A `default_agent` check carries `target: { principal, channel_type }` (`null` =
everyone or every channel) and its message names the entry; other checks carry no `target`. A request
that covers several agents names every one: the Agent Builder's plugin MCP grant is checked for every agent
holding the plugin, `changes` holds the checks of all of them, and `slugs` (the refused agents) stays.
*Source: ADR 0388 items 1–3; ADR 0410 item 1.*

<a id="agt-118"></a>**AGT-118** — The refusal carries `confirmToken`, a canonical digest of `changes`
(checks and every list inside sorted; prose and display names left out), prefix `brc3:`. Per check
it binds: change, agent, lead or leads, members, `broad`, every system of the reach with read and/or
write, the granted kernel capabilities, per exposed member its grants and systems with read/write,
and for `default_agent` the `target`. It is no secret; clients treat it as opaque; it is never
stored, and the gate stays a pure function of the request and the current state.
*Source: ADR 0388 item 4; ADR 0401 item 1; ADR 0410 item 2.*

<a id="agt-119"></a>**AGT-119** — `confirmBroadReach: true` with `confirmToken` makes the gate recompute
the checks: equal → the write goes on; different (also a token with another prefix, or one shown for
another default entry) → 409 again with the current `changes`, the current token and
`staleConfirmation: true`, nothing written; no check left → the write goes on. `confirmBroadReach:
true` without a token confirms whatever applies at that moment. The audit entry of a confirmed
change (`agent.broad_reach_grant`, `agent.broad_reach_default` with `target` in `after`,
`agent.broad_reach_team`) carries every check it covered. The default-agent table (`PUT|DELETE
/api/v1/admin/default-agents`) writes its entry, `agent.default_entry.set|delete` and `agent.broad_reach_default` in one
transaction ([AUT-114](auth-api.md#aut-114)): a failed row answers 500 with no entry written, and the routing registry
reloads only after the commit.
*Source: ADR 0388 items 5–7; ADR 0410 items 2–3; ADR 0482.*

<a id="agt-120"></a>**AGT-120** — Every caller passes `confirmToken` to the gate: the agents router's
plugin grant and availability routes, the team member route, the default-agent table, and the Agent
Builder grant paths; a new caller does the same, and a caller that aggregates several gate results
answers with `unconfirmedRefusal` over all of them; the Agent Builder answers a `confirmToken` that is not a string
of at most 200 characters `400 invalid_confirm_token` when it runs a check (an MCP allowlist edit that adds no tool
skips the check and the token is not read). Every route that runs a check runs its handler
inside one in-process lock (`withBroadReachLock`) from before the check until the handler settles;
a hanging handler releases it after 60 s, logged. Database-wide serialisation is a precondition of
running several kernel processes on one database.
*Source: ADR 0388 item 8; ADR 0401 item 2; ADR 0410 item 5.*

<a id="agt-121"></a>**AGT-121** — A granted `kernel:<capability>` row is listed in the reach
(`kernel_capabilities`) and bound by the token but is no connected system: it never counts towards
"every connected system" and never makes a reach broad by itself. The instance default's reach is the
base modules (`instance_default: true`, no systems), its stored rows reported as `inactive_grants`;
checks still count those rows where the default is a holder (over-asking accepted).
*Source: ADR 0401 items 3–4.*

<a id="agt-122"></a>**AGT-122** — Accepted by the owner: a client that sends no token is not protected
against a state that changed in between (the token cannot be mandatory without breaking flag-only
clients) and proves equal checks, not that a person read them; the lock is per process, so two kernel
processes on one database can each pass a check against the state before the other's write (several
kernel processes are not supported until database-wide serialisation exists, #2517); all gated
writes of an instance wait for each other; a client holding an older refusal across an update sees
one more refusal.
*Source: ADR 0388; ADR 0401; ADR 0410.*

## Workforce plans

<a id="agt-123"></a>**AGT-123** — A workforce plan (version 1) is inactive data: agents (slug, name,
role, description, instructions, language, area, personality, capabilities, `available_to_everyone`;
at most 12), teams, directed consultations and open points. The personality (`personality`) uses the identity route's
schema; the plan has no limits field. `capabilities` are capability
plugin ids and `kernel:<id>`; an unknown id is the error `unknown_capability`; what neither the
instance nor its store has becomes an `open_point`, never a grant. A plan only adds: an existing
slug changes only the fields stated, grants and relations are only added, nothing is removed or
renamed (`rename_ignored`), and only `standard` agents are created or changed (`blueprint`).
*Source: ADR 0385 items 1–3, 10.*

<a id="agt-124"></a>**AGT-124** — `POST /api/v1/admin/workforce/plan` (`{ prompt, plan? }`, prompt at
most 8,000 characters) is the admin job `workforce_plan`: one `complete` call on the instance's
main model plus at most one correction round, as no agent, without tools, writing nothing; the answer
is read as data against the schema; a follow-up returns the whole changed plan. Before the check the
kernel sets `available_to_everyone` to `false` and turns capabilities the instance lacks into open
points. The audit entry `workforce.plan_generate` records actor, model, `attempts` and the prompt's
length and SHA-256, never its text, with `outcome` `generated` (plus `agents`) or, for aborted and failed runs,
`aborted` or `failed` (plus `error_code`, no `agents`). The usage ledger records the call by source `workforce-plan`.
*Source: ADR 0385 item 4.*

<a id="agt-125"></a>**AGT-125** — The planning call is aborted when the client closes the connection,
the admin job is cancelled or hits its deadline, or the planner times out; no correction round
follows an abort, which answers `502 workforce.model_failed`. One plan per administrator per kernel
process: a second request is `409 workforce.plan_running`. The inventory in the prompt is at most
60,000 characters, shortened in a fixed order (store templates lose instructions and personality, store
offers lose description and templates, store offers are left out with a note to ask, then the same
for installed capabilities; agents and installed capabilities stay); if it still does not fit, no
model is asked: `413 workforce.prompt_too_large`. A follow-up's draft is never shortened, goes
without confirmations, availability and disclosure, and above 60,000 characters is the same 413.
Template personalities reach the model as known sliders plus a note cut to 500 characters, named as
third-party text.
*Source: ADR 0400 items 3–6.*

<a id="agt-126"></a>**AGT-126** — `POST /api/v1/admin/workforce/plan/compile` (`{ plan }`) runs no
model; the model step runs the same check. The check reads the plan strictly against an inventory read
once per request: slugs, capabilities, relation targets, no self relation (`consult_self`,
`team_self`), no team cycle, one lead per member where the kernel holds one (`team_two_leads`), no
grant for the instance default (`default_agent_base_only`). An `error` blocks the plan; a `warning`
does not. Check and compile are pure. The compile is a diff: what holds yields no step, so a partly
applied plan compiles to what is missing. The answer is `{ plan, issues, steps }`, each step `{ id,
kind, agent, subject, request: { method, path, body } }`, in a fixed order: create new agents; per
agent identity, area and one grant per capability; consultation switches; consultation grants; team
memberships; availability last. The kernel has no route that applies a plan; each step's route
checks and audits under the administrator who runs it.
*Source: ADR 0385 items 5–8.*

<a id="agt-127"></a>**AGT-127** — `available_to_everyone` and a consultation's `disclosure` (default
`none`) are never taken from a model: reset unless the client's draft already carried the administrator's
choice for the same agent or pair, and kept on a follow-up only while the capabilities concerned stay
the same (otherwise off, with an open point). A consultation step names its grant in full:
`allowedCapabilities` is the intersection after the plan (without `kernel:` capabilities and
uninstalled plugins), `disclosure.default` the plan's level; warnings `consult_no_shared_capability`,
`consult_discloses_nothing`, `grant_to_agent_for_everyone`.
*Source: ADR 0385 items 9, 19.*

<a id="agt-128"></a>**AGT-128** — A plan never overwrites a stored identity value by itself. An identity
step lists its `changes` and sends the identity revision the plan was compiled at (`expected_revision`,
409 when edited since). `proposals` lists every changed field with stored and planned value and a
token `<name>#<digest>` bound to the value; `agents[].confirmed_changes` holds the administrator's tokens;
a model confirms nothing and a changed value needs a new token; only confirmed fields are written.
A field empty today is filled without confirmation and listed with `before: null`, `fills_empty:
true`, `confirmed: true`, except on the instance default, where every fill needs a token. A job (`role`)
empty in the identity but shown from the registry description is an overwrite, unless the plan
writes exactly that description, which counts as a fill. A personality is
merged: stated sliders override, others stay; the plan's note is appended to the stored note (a plan
note containing the stored note is taken as is, the new part cut to fit at 2,000 characters);
replacing the note needs `replace_personality_notes` and its own proposal `personality_notes`. A new agent
gets the plan's personality. The response lists per capability whether it writes (`capabilities[].writes`).
*Source: ADR 0385 items 10, 19; ADR 0400 items 1–2.*

<a id="agt-129"></a>**AGT-129** — Readiness per capability: `not_installed`, `config_required`,
`connection_failed`, `awaiting_llm`, `errored`, `ready`; the model sees only `ready`, `needs_setup` or
`not_installed`, never a setup value, field name or connection detail. Not ready is a warning
(`capability_not_installed`, `capability_not_connected`); an uninstalled plugin's grant step has
`request: null`, `unavailable: 'system_not_installed'`. No install or configuration route, no
secret in a plan; a plugin is granted whole; for `depends_on` chains the parents that are not
ready are listed in `requires` (`capability_requires_system`) and never granted. Standard-blueprint
templates of capability plugins may be referenced as `agents[].template` (`{ capability, id }`),
information only; an unknown template is dropped from a model's answer or warned (`unknown_template`).
*Source: ADR 0385 items 13–14.*

<a id="agt-130"></a>**AGT-130** — Teams in plans: without the team relation a team step has `request:
null`, `unavailable: 'team_relation'` (`team_relation_unavailable`); a team writes no consultation
grant by itself. Where the team covers lead → direct member, the plan writes no switch or grant for
that pair (`consult_covered_by_team`, dropped from a model's answer); members stay available to
nobody; a team led by the instance default covers nothing (`team_lead_is_default_agent`). With
several leads allowed, each missing pair is one step and no step removes an agent from a team.
Job, description, instructions and personality notes never name colleagues (`text_names_agents`; names
under four letters are not matched). Where broad-reach confirmation applies, the compile marks the
steps it expects (`steps[].confirmation`) and warns `reach_needs_confirmation`; a plan never confirms
ahead and no compiled request carries `confirmBroadReach`.
*Source: ADR 0385 items 11, 15–18; ADR 0387 item 12.*

<a id="agt-131"></a>**AGT-131** — Accepted by the owner: applying a plan is not atomic; steps other than
identity send no `expected_revision`; the step list is a kernel–client contract pinned by
`workforcePlan.test.ts`; third-party names and texts reach the planning model, cut and marked as
data, and empty fields are filled without confirmation (except on the default agent); on a very large
store the model does not see every offer, and an instance with thousands of agents cannot plan
(413).
*Source: ADR 0385; ADR 0400.*

## Routine routes

<a id="agt-148"></a>**AGT-148** — `/routines/:id` and `/routines/:id/…/:runId` answer a malformed id with `404
routines.not_found` / `404 routines.run_not_found` (`requireUuidParam`) before any store call. `PATCH /routines/:id/status`,
`PUT /routines/:id/template` and `DELETE /routines/:id` write the routine row (status and deadline, template, delete;
the row locked `FOR UPDATE` for the audit's `before`) and its `routine.*` audit row in one transaction
([AUT-114](auth-api.md#aut-114)): a failed row answers 500 and the routine is as it was. The scheduler, a run in flight
and the transcript purge follow only after the commit; a pause or resume of one routine, by an administrator or its
owner, waits for another one's step and scheduler change (per kernel process), so a resumed routine ends armed. The
deadline sweep pauses a routine and ends its trigger only while the row still has the deadline it read, so a resume or
renewal that commits in between stands. `POST /routines/:id/trigger` starts a run, not a row change; its
`routine.trigger` row stays best effort.
*Source: ADR 0038; ADR 0482.*
Tested by: `test/routinesAuditStep.test.ts` › pause: a failing audit row answers 500, the routine stays active and armed · delete: a failing audit row answers 500, the routine stays and stays armed
Tested by: `test/routineRunner.test.ts` › touches the scheduler only after the commit, never for a rolled-back step · waits for the step and its scheduler change, so the resumed routine ends armed
Tested by: `test/routineTriggers.pg.test.ts` › a deadline cleared after the sweep read it does not pause the routine or end its trigger

<a id="agt-149"></a>**AGT-149** — A web routine (`channel = 'web'`) runs its turns with the account origin built from
`routine.userId`. A routine created in a channel's one-to-one chat runs with `routines.chat_origin` (routines migration
0018): the chat part of the creating turn's origin (channel type, scope, container, chat type, channel chat id; no
message id, speaker or Entra tenant), taken at `manage_routine` `create` from the kernel's record of the turn
(`AgentTurnIdentity.chatOrigin`), never from the turn scope or the model. The record has one only for a turn a person
started in a channel (not unattended, not a consultation or engine turn), and it is stored only when the routine writes
back into that chat (not with `targetEmail`), the record names the routine's own `userId` and channel, and one person
reads the chat (`personal` scope, chat type not `group`). The run is then the same person in the same room as a chat
turn there: the sender, an account link included, is resolved at each run. A run installs no roster, so a chat more
than one person reads is never its origin, neither stored nor applied: as a shared room without a roster the audience
floor ([AGT-170](agent-model-runtime-agent.md#agt-170)) would refuse every tool. Without an applied chat origin (also when its channel
type is not the routine's channel) the run has no origin: its owner and only reader is the raw `routine.userId`.
Accepted: routines created in a group chat, and those created before migration 0018 until deleted and created again,
run that way; such a run keeps its tools, and what it reads from chats of a linked account is withheld.
`routines.origin_scope` (routines migration 0013): a
`manage_routine` `create` stores the creating turn's `sessionScope` only for a routine that writes back into that
chat on a channel (not `web`, not with `targetEmail`); the delivery lookup of [AGT-41](agent-model.md#agt-41) reads
it. Accepted: routines created before have no `origin_scope` and get no delivery context until re-created; the block shows
the run's answer, not a template routine's card.
*Source: ADR 0182; ADR 0279; ADR 0019; ADR 0020.*
Tested by: `test/routineChatOrigin.test.ts` › keeps what names the chat and drops what belongs to one message · not when the record names another sender or another channel than the routine · not for a routine that delivers to another person
Tested by: `test/routineGroupChatRun.test.ts` › a routine created in a group chat stores no chat and keeps using its tools · a group chat on a stored row is not applied either · a routine created in a one-to-one chat runs in that chat and uses its tools
Tested by: `test/discretion/routineChatOriginDiscretion.test.ts` › with the recorded chat the reminder reaches the DM of the linked account · without it the raw channel id is the only reader and the answer is refused · an identity that is no longer linked does not read what the account was told

<a id="agt-150"></a>**AGT-150** — A routine records the creating turn's `mcpUserKey` (the session's OAuth key or the
channel IdP subject, never a client header) in `routines.mcp_user_key` and runs its turns as it. Without one it fails
closed on `per_user` OAuth servers, with a message that tells the owner to re-create it from a signed-in chat (not to
sign in); a repeated identical create of an active routine returns the existing routine. Accepted by the maintainers:
a routine created before the column existed has no identity and keeps failing on `per_user` servers until re-created;
the recorded identity is the creator's, so after a disconnect the routine fails closed, after reassignment it still
acts as the creator, and `POST /routines/:id/trigger` by an administrator runs with the owner's per-user token;
`routines.user_id` may come from `resolveUserId` (header fallback) while `mcp_user_key` comes only from the session or
an attested identity, so the two can name different people, and the MCP identity is the trustworthy one.
*Source: ADR 0206.*

<a id="agt-151"></a>**AGT-151** — `DELETE /api/v1/admin/agents/:slug/graph/edges/:id?kind=helper` deletes the helper
together with its own grants and audits `agent.helper_change`; `kind=working_mode` detaches the working mode only
from the agent in the path: the id must be `working_mode:<that agent's id>:<uuid>`, else `409 config_validation`. An
unknown kind is refused the same way.
*Source: ADR 0238.*

## Working mode, personality and helper in code

<a id="agt-152"></a>**AGT-152** — A working mode is stored and served under that name. Core migration
`0151_agent_working_modes.sql` renames `agent_persona_skills` to `agent_working_modes` with its indexes
and keys; rows are unchanged. Routes: `POST /api/v1/admin/agents/:slug/working-modes` and `DELETE
…/working-modes/:skillId` (the old paths answer 404). `GET …/agents/:slug/graph` answers
`agent.workingModeIds`; a mode's edge has `kind: "working_mode"` and the id
`working_mode:<agentId>:<skillId>`. The blueprint omission is `working_mode` (`BLUEPRINT_OMISSIONS`,
`blueprint.omits`, `omission` of `409 blueprint_omission`); the old manifest value is refused
([PLG-132](plugin-platform.md#plg-132)). New audit rows carry `agent.working_mode_change`; earlier rows
keep `agent.persona_skill_change`. Creating an editable copy of an imported skill moves helper
and working mode links to it in the same transaction, preserving working mode order. Reopening an
existing copy leaves assignments unchanged. Accepted: no rollback across the migration.
*Source: ADR 0460.*

<a id="agt-153"></a>**AGT-153** — An agent's personality is stored and served under that name. Core
migration `0152_agent_identity_personality.sql` renames `agent_identities.persona` to `personality`; the
JSON keeps its keys (`axes`, `custom_notes`, `template`). The prompt section is `<personality>`, between
instructions and boundaries; `recomposeStaleIdentities` recompiles every stored prompt at the first
start, so each agent's prompt changes once. `GET` and `PUT …/agents/:slug/identity` carry `personality`
and `personality_baseline`; a `PUT` body that still carries `persona` is refused `400
identity_field_renamed` and nothing is stored. Agent templates carry `personality`; the workforce plan
carries `agents[].personality`, `replace_personality_notes` and the change fields `personality`,
`personality_notes` (strict schema: old keys are rejected). Blueprint contract findings use
`personality.axes.<axis>`, `personality_axis_above_bound`, `personality_axis_below_bound`. A plugin has
no identity: `package.identity_declared`, `install.identity_declared`
([PLG-9](plugin-platform.md#plg-9)). `persona` stays, next to `personality`, in the four lists of what
a third party may still send (refused manifest keys, working-mode frontmatter and request fields,
`RETIRED_SPEC_KEYS`). New audit rows carry `personality_updated`. Accepted: no rollback across the
migration.
*Source: ADR 0461.*

<a id="agt-154"></a>**AGT-154** — A helper is stored and served under that name. Core migration
`0153_agent_helpers.sql` renames `agent_subagents` to `agent_helpers` and `agent_tool_grants.subagent_id`
to `helper_id` with constraints, indexes and the change trigger, and rewrites `mcp_call_log.caller_kind`
(`helper`), `tasks.kind` (`helper.<name>`) and the privacy pseudo-tool (`helper`); knowledge-graph
migration `0042_helper_usage_source.sql` rewrites `token_usage.source`. Routes: `…/agents/:slug/helpers[/:id]`;
fields `helpers`, `helperId`, `helperName`, `helper_id`; node and edge ids `helper:<uuid>`; error
`helper_not_found`; audit `agent.helper_change` with target `helper:<id>` (earlier rows keep the old
strings). Environment: `HELPER_MODEL`, `HELPER_MAX_TOKENS`, `HELPER_MAX_ITERATIONS`, `HELPER_EFFORT`,
`LONG_RUNNING_HELPER_TOOLS`; agent runtime config key `helper_model`
([PLG-134](plugin-platform-services.md#plg-134)). The model reads "helper" / "Helfer"; the fallback tool
name is `ask_helper`, the `ask_<name>` tools of existing helpers keep their names. Accepted: no rollback
across the migration (the way back is the database backup); an administrator's `non_personal_fields`
entry naming the pseudo-tool `sub-agent` is not rewritten.
*Source: ADR 0462.*

<a id="agt-155"></a>**AGT-155** — An agent's fixed form is stored, declared and served as its blueprint. Core
migration `0155_agent_blueprints.sql` renames `agent_archetypes` to `agent_blueprints`, `agents.archetype` and
`agents.archetype_settings` to `blueprint` and `blueprint_settings` with constraints and indexes, the trigger to
`agents_blueprint_immutable` (function `agents_refuse_blueprint_change()`; the PL/pgSQL bodies that read the column
are re-created), and rewrites the reservation `holder_kind` (`blueprint_process`), the reasons "blueprint plugin
removed" and `system_notice_outbox.code` (`blueprint_plugin_removed`). Manifest: kind `blueprint`, block
`blueprint:` (`blueprint.omits`, `blueprint.agent_settings`). Routes: `/api/v1/admin/blueprints`,
`…/agents/:slug/blueprint-settings`; fields `blueprint`, `blueprint_settings`; codes `blueprint_omission`,
`install.blueprint_confirmation_required`, `package.blueprint_confirmation_required`; plugin-api
`AgentProfile.blueprint` / `.blueprintSettings`, service `blueprintProcesses:<id>`. The old word is refused by name
and never read: kind `archetype` is a row in `retiredPluginKinds.ts` ([PLG-126](plugin-platform.md#plg-126) to
[PLG-129](plugin-platform.md#plg-129)); the block `archetype:` and the template key `agent_templates[].archetype`
are refused as [PLG-132](plugin-platform.md#plg-132); `POST /api/v1/admin/agents` with a body field `archetype`
answers a validation error naming `blueprint`. The former spellings stand in `src/plugins/formerBlueprintNames.ts`
only; the refusals cite ADR 0457. Frozen: the HMAC label `idaria:archetype-db:v1:` of a blueprint plugin's role
passwords (`src/platform/blueprintDatabase.ts`; a new label would change every password); the old relation names in
`kernelSqlRelations.ts`, reserved from plugin SQL; audit rows keep `agent.archetype_settings_change`. Accepted: no
rollback across the migration. Tests: `blueprintVocabularyGuard.test.ts` ("the role password is derived with the
label of the first release", "the relation names of the applied migrations stay reserved next to the new ones", "the
rename migrations rewrite no row of the admin audit log"), `blueprintRetiredKind.test.ts`,
`retiredManifestNames.test.ts`, `blueprintModeratorRenameMigrations.pg.test.ts`.
*Source: ADR 0466.*
