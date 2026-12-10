# Agent model — rules (core)

<!-- Part 1 of the agent-model spec. Parts: agent-model.md (core: agents, routing, identity,
archetypes, envelope, triggers, routines, configuration), agent-model-consultation.md
(consultation, discretion, identity judge), agent-model-teams.md, agent-model-rooms.md
(co-invitation, room access), agent-model-workforce.md (workforce plans, broad reach),
agent-model-access.md (tool grants, access scopes, CRM writes). Rule ids are unique
across the parts. -->

**Code:** `middleware/packages/harness-orchestrator/src` (routing, registry, identity guard,
consultation tool, discretion), `middleware/src/agents`, `middleware/src/triggers`,
`middleware/src/plugins/routines`, `middleware/src/routes/operatorAgents.ts`,
`middleware/src/platform/agentEndOfService.ts`, `middleware/src/scheduler/zonedCron.ts`
**Decisions:** [ADR-0012](../adr/0012-agents-are-virtual-employees.md) agents are virtual employees,
[ADR-0013](../adr/0013-speaker-stamping-and-identity-guard.md) speaker stamping and identity guard,
[ADR-0015](../adr/0015-agent-archetypes-and-archetype-plugins.md) agent archetypes,
[ADR-0016](../adr/0016-least-privilege-and-the-agent-envelope.md) least privilege and the envelope,
[ADR-0020](../adr/0020-proactive-agents-with-bounded-triggers.md) bounded triggers,
[ADR-0021](../adr/0021-deterministic-first-side-channels-and-uncluttered-answers.md) deterministic first,
[ADR-0036](../adr/0036-agent-names-are-not-personal-data.md) agent names are not personal data

## Agents and routing

<a id="agt-1"></a>**AGT-1** — The agent is the only actor: only agents and `system` speak to people.
Below the agents runs the management layer (routing, identity, permissions, discretion, Privacy
Shield, scheduling, audit, Conductor). It never answers, has no persona and never uses a model to
choose who answers. "Orchestrator" is not a product term; it survives only as the package name
`harness-orchestrator`.
*Source: ADR 0012 items 1–2.*

<a id="agt-2"></a>**AGT-2** — Routing (INV-1), first match decides: explicit addressing (own channel
identity, mention, explicit agent id or selection, API slug) → the sender's stored selection for
the conversation → the conversation's binding → the default-agent table ((user, channel), (user),
(channel), instance; the first existing entry wins, `off` included; each entry names an agent or
is `off`) → a `system` notice. A fresh instance starts with the instance entry `off`.
*Source: ADR 0012 item 3.*

<a id="agt-3"></a>**AGT-3** — Availability (who may use an agent, in which channels: everyone, named
people, groups) is checked before every turn, explicit addressing included. A fresh agent is
available to nobody. Exceptions: a member its lead asks in a team consultation is not checked
against its own availability ([AGT-86](agent-model-teams.md#agt-86)); in a room a member
joined with its lead, a person who may use the lead may address the member
([AGT-103](agent-model-rooms.md#agt-103)); in a room an agent was invited into or bound to,
the people the giver covered may use it there, only by self-addressing and that room's binding,
never through a default entry ([AGT-109](agent-model-rooms.md#agt-109)).
*Source: ADR 0012 item 4; ADR 0387 item 4; ADR 0386 item 8; ADR 0389 items 6, 12.*

<a id="agt-4"></a>**AGT-4** — Fail loud (INV-7): a disabled, deleted, unavailable or failing agent
produces a `system` notice naming the agent and the reason (`agent_disabled`, `agent_deleted`,
`agent_not_available`, `agent_unknown`, `agent_error`; `no_agent` when nothing applies), never a
silent fallback to another agent.
*Source: ADR 0012 item 5.*

<a id="agt-5"></a>**AGT-5** — Deleting an agent keeps a tombstone; bindings and default entries keep
pointing at it; a tombstone cannot be restored. Gone for good: Direct Line (`#token`, sticky mode),
a fallback agent with a special role, the seeded "Standard Orchestrator" and a delegating default
identity text.
*Source: ADR 0012 items 5–6.*

<a id="agt-6"></a>**AGT-6** — Internal helpers (DB sub-agents, `agent_subagents`) run strictly inside
their agent's envelope: same or narrower grants and memory scope, a model the agent's policy
allows, the agent's budget, no name towards people, shown in the trace as the agent's own work,
never listed as consulted agents. Persona skills are working modes: selected per turn, loaded
beneath the fixed identity, never replacing it; shown as "mode: X", never "answering as X".
Anything that needs another envelope is a consultation ([AGT-56](agent-model-consultation.md#agt-56)).
*Source: ADR 0012 item 7; ADR 0016.*

## Speaker and identity guard

<a id="agt-7"></a>**AGT-7** — Every user-visible answer carries `speaker: { kind: 'agent', agentId,
slug, displayName, avatarUrl? } | { kind: 'system' }`, set from the routing decision, never from
model output.
*Source: ADR 0013.*

<a id="agt-8"></a>**AGT-8** — Every user-visible output goes through one emitter that stamps the
speaker; a path that cannot name its speaker cannot emit. Each emission declares its type: `prose`
(identity guard), `template` (a registered template id and typed values, no model), `data`
(discretion and audience only, never seen by a model), `system` (template rules, speaker `system`).
*Source: ADR 0013.*

<a id="agt-9"></a>**AGT-9** — The identity guard is mandatory, fails closed and is independent of the
fact verifier and its settings. It blocks claims to be human and claims to be, or quote, another
agent outside a harness consultation reference. A deterministic check against the directory of
names and aliases runs first; the model layer judges what it marks suspicious, on shield-masked text; a judge error or
timeout blocks. Structural attribution is guaranteed; textual claims are guarded with coverage
defined by tests, and the guard is never called a proof.
*Source: ADR 0013.*

<a id="agt-10"></a>**AGT-10** — Streaming: a complete sentence is released only after it passes
together with all text so far; a failure or timeout blocks the rest and appends an honest `system`
notice.
*Source: ADR 0013.*

<a id="agt-11"></a>**AGT-11** — Sentence-wise release adds latency to streamed answers, and the model
layer costs a model call where it runs. Accepted by the owner.
*Source: ADR 0013.*

## Archetypes

<a id="agt-12"></a>**AGT-12** — `agents.archetype` defaults to `standard`, is set at creation and is
immutable. The kernel keeps an archetype registry: `standard` is built in and cannot be redefined;
archetype plugins (manifest kind `archetype`) register the others, today `facilitator`.
*Source: ADR 0015.*

<a id="agt-13"></a>**AGT-13** — An archetype declares a descriptor the kernel enforces: what it
inherits, adds and deliberately omits (grants, memory, consultation, default-agent role, fast lane,
…), its role contract and persona bounds. Callers ask `archetypeOmits`, never "is this a
facilitator". An unregistered archetype omits everything. Offering an omitted thing is refused
(`ArchetypeOmissionError`, `409 facilitator_omission` for every archetype). Known deviation: see [#2773](https://github.com/byte5ai/idaria/issues/2773).
*Source: ADR 0015.*

<a id="agt-14"></a>**AGT-14** — For every archetype the kernel stays responsible for identity,
speaker, INV-1 to INV-11, refusing omitted grants, discretion and every model turn (model policy,
Privacy Shield, budgets, deadlines, kill switch).
*Source: ADR 0015.*

<a id="agt-15"></a>**AGT-15** — End of service runs when one agent is disabled or deleted: its running
processes end `aborted`; reservations, scopes, grants and jobs are revoked; each home conversation
gets a `system` notice. Agents are disabled, never converted to another archetype.
*Source: ADR 0015.*

## Envelope and least privilege

<a id="agt-16"></a>**AGT-16** — An agent's envelope ("no more, no less", INV-2) is its identity,
instructions, personality, boundaries, model policy, skills, capability grants and memory scope,
capped by the audience's rights. Every path that answers for an agent, deterministic ones
included, renders under its identity and boundaries.
*Source: ADR 0016.*

<a id="agt-17"></a>**AGT-17** — No auto-attach: installing a capability plugin grants it to no agent;
it is only offered for agents the operator picks. No instance ships an agent with access to every
connected system; onboarding creates the first agent with an explicit choice of capabilities.
*Source: ADR 0016.*

<a id="agt-18"></a>**AGT-18** — Reach (every system an agent can read or write, read and write
separated) is computed per agent and served for the agent page and the directory.
*Source: ADR 0016.*

<a id="agt-19"></a>**AGT-19** — Granting all-system access, or making such an agent a per-user or
per-channel default, needs explicit confirmation (`409 broad_reach_confirmation_required`, then
`confirmBroadReach`) and is audited. The instance default is governed by AGT-23 instead. The
confirmation's binding is in [AGT-117](agent-model-workforce.md#agt-117).
*Source: ADR 0016; ADR 0366.*

<a id="agt-20"></a>**AGT-20** — The audience provider (audience floor) is on by default
(`AUDIENCE_FLOOR_ENABLED`, default `true`).
*Source: ADR 0016 (G15).*

<a id="agt-21"></a>**AGT-21** — Base modules are one fixed kernel list
(`kernelCapabilities.ts`). A base module reaches no system outside the instance, writes nothing
outside the agent's own envelope, executes no code, publishes nothing and starts nothing that runs
later. Today: `memory` (own scope), `read_attachment` (files of the current turn),
`ask_user_choice`, `suggest_follow_ups`, `get_chat_participants`, `consult`,
`query_knowledge_graph` and `query_dataset` (read only, under the turn's audience boundary),
`deliver_data`. Adding a tool to the list changes ADR 0016.
*Source: ADR 0366.*

<a id="agt-22"></a>**AGT-22** — Every kernel-registered tool that is not a base module is a kernel
capability with a stable id, held only through an explicit grant that is stored, audited and
refused like a plugin grant: an `agent_plugins` row with `plugin_id` `kernel:<capability>`.
Capabilities: `sandbox` (`execute`), `publish` (`publish`, `publish_rollback`), `processMemory`
(`write_process`, `edit_process`, `query_processes`, `run_stored_process`), `routines`
(`manage_routine`), `triggers` (`on_event`, `wake_at`, `wake_every`, `list_triggers`,
`cancel_trigger`), `transcription` (`transcribe_recording`), `calendar` (`find_free_slots`,
`book_meeting`), `selfExtension` (`request_self_extension`). The credential broker tools keep their
own grant. A kernel tool on none of these lists is refused for every agent with a grant set (fail
closed); a guard test (`defaultAgentBaseModules.test.ts`) keeps the lists complete. Facilitators
keep the stricter `tool_grant` omission. Known deviation: see [#2774](https://github.com/byte5ai/idaria/issues/2774).
*Source: ADR 0366.*

<a id="agt-23"></a>**AGT-23** — The instance default agent holds only the base modules, whatever grant
rows exist. The admin API refuses to grant a plugin, a kernel capability or an MCP tool to the
agent that is the instance default, and refuses to make an agent with such grants the instance
default: both `409 default_agent_base_only`. Which agent is the instance default is read live on
every grant check. Stored grant rows of the default stay unused and are named once per change in
the registry log; a write that only removes grants from the default passes, and so does re-saving
it. Helpers, skills and working modes can be configured on the default, but at run time their tools
are unavailable there (only `consult` passes among domain tools). Per-user and per-channel defaults
keep AGT-19.
*Source: ADR 0366.*

<a id="agt-24"></a>**AGT-24** — Every surface without an agent of its own (canvas deterministic
actions, unbound channel keys, ownerless routines, the shared `chatAgent@1`) gets the instance
default and so the base set; a surface that needs more is bound to a named agent. A boot without a
registry builds the legacy bundle with the base set only.
*Source: ADR 0366.*

<a id="agt-25"></a>**AGT-25** — Migration `0128_kernel_capability_grants_for_existing_agents` wrote one
`kernel:*` row per capability for every live non-facilitator agent except the instance default;
agents created later start without kernel capabilities.
*Source: ADR 0366.*

<a id="agt-26"></a>**AGT-26** — Instances that ran their work on the default agent lost those tools on
upgrade until a named agent is created and bound; canvas deterministic actions on plugin tools do
not work on the default agent. Accepted by the owner.
*Source: ADR 0366.*

## Agent names

<a id="agt-27"></a>**AGT-27** — The kernel service `agentNames@1` publishes the slugs, display names
and identity names of every existing agent, enabled or not; deleted agents are left out, and every
name an active user bears is removed. Unknown inputs give `null`. The speaking agent's own names
(plus the platform assistant name when it signs with that) travel per turn as `ownNames`. How the
Privacy Shield uses them is in the privacy spec.
*Source: ADR 0036.*

## Deterministic first

<a id="agt-28"></a>**AGT-28** — Before a step uses a model, its design states why a deterministic path
is not enough (INV-11). Deterministic by default: routing, permissions, discretion, counting,
scheduling, pre-checks, templates, data retrieval, formatting, rendering, protocol assembly,
delivery. A model only for free-text understanding, judgement, open reasoning and situational
language.
*Source: ADR 0021.*

<a id="agt-29"></a>**AGT-29** — Side channel for data (`deliver_data`): the agent decides which data
action runs, using only its own read tools; a boundary check runs on the action description first;
the harness executes it under the agent's grants, applies discretion and the audience floor, and
renders the result as emission type `data` under the agent's identity. The model gets a status
(success, row count, columns, refusal), not the rows, and gets exactly the fields it needs, masked,
only when it must reason over them.
*Source: ADR 0021.*

## Triggers

<a id="agt-30"></a>**AGT-30** — No fixed heartbeats. Agents create three trigger kinds through harness
tools: `on_event(filter, purpose, context, until, max_fires)` (preferred wherever an event exists),
`wake_at(time, purpose, context, until)` (one-shot), `wake_every(interval, purpose, context, until,
max_runs)` (recurring only while needed). An event-source catalogue lists what the agent's channels
and capabilities offer; events flow over the Conductor event bus. Action types, cheapest first:
`check`, `post` (template) and `deliver` (side channel) run without a model; `turn` only where
judgement or language is needed; triggers chain them.
*Source: ADR 0020.*

<a id="agt-31"></a>**AGT-31** — Harness guarantees no prompt or plugin can override: a mandatory
`until` within instance caps; `max_runs` for recurring (`max_fires` for hooks); a bound context that
ends the trigger; minimum intervals and a maximum of active triggers per agent; cost caps per
firing, per trigger, per agent per month and per instance per month, checked before each firing; an
instance-wide kill switch; a deterministic pre-check before any model call; a circuit breaker on
consecutive failures or ineffective turns (a check that finds nothing is a success); durable,
leased, at most once per occurrence, with delivery classes `droppable` (default) and `essential`.
Defaults (`TRIGGER_*`): until 90 days one-shot, 30 days recurring, 12 h for a live context; minimum
interval 15 min (1 min live); 50 active per agent; at most $1 per firing and $20 per trigger;
$25 per agent and $200 per instance per month; breaker after 3 failures or 3 ineffective turns.
*Source: ADR 0020.*

<a id="agt-32"></a>**AGT-32** — A firing follows the rules of any turn: the agent's envelope, the
discretion labels of the creating context, recipient grants, the communication profile, quiet
hours and the per-recipient rate limit. Operators see every active trigger with purpose, deadline
and cost; people can ask an agent what it watches (`list_triggers`); every creation, firing and end
is audited.
*Source: ADR 0020.*

<a id="agt-33"></a>**AGT-33** — Routines are user-requested triggers and keep their human ownership,
controls and cron semantics. Learning and consolidation are bounded batch triggers of the memory's
owner agent.
*Source: ADR 0020.*

<a id="agt-34"></a>**AGT-34** — `TriggerEnvelope.timezone` carries the creating turn's zone
(`userTimeZone`, else `PROACTIVE_TIMEZONE`, via `resolveTimeZone`). The policy uses it when the
request names no `timezone`; for `wake_every` a zone the model names wins. Triggers the kernel
creates (routines, schedules, batch jobs) keep the zone they pass. The trigger tools' summary
always names `timezone`, and `atLocal` (the firing time in that zone) for a one-shot.
*Source: ADR 0297.*

<a id="agt-35"></a>**AGT-35** — A `wake_every` cron without a zone runs in the person's zone; existing
triggers keep their stored zone (NULL = UTC). A `wake_at.time` or `until` given as a date-time
without offset is read in the server's zone; `atLocal` shows the result and the tool description
prefers durations. Accepted.
*Source: ADR 0297.*

## Routines

<a id="agt-36"></a>**AGT-36** — `scheduler/zonedCron.ts` is the one place that answers when a pattern
fires and in which zone. A routine stores `routines.timezone`, resolved at creation from the
creator's zone when the channel knows it, else `PROACTIVE_TIMEZONE`, else UTC; its trigger gets the
same zone; a row without a zone keeps UTC. The creating surface names the next run with its zone.
*Source: ADR 0240.*

<a id="agt-37"></a>**AGT-37** — `checkCronSchedule` runs before a recurring routine or Conductor
schedule is stored and refuses with a typed code: unknown zone (`invalid_timezone`), `?`
(`question_mark`), anything but a plain 5-field pattern of digits, `*`, `,`, `-`, `/`
(`unsupported_syntax`; no `@daily`, `L`, `W`, `#`), unparsable (`invalid_pattern`), fewer than two
upcoming runs (`fires_at_most_once`), shortest gap below the minimum interval (`too_frequent`). On
success it returns the next run. Stored rows keep the legacy `?` meaning (`cronerCompat.ts`). Agent
`wake_every` triggers are checked by the trigger policy instead (`invalid`,
`interval_too_short`). Known deviation: see [#2775](https://github.com/byte5ai/idaria/issues/2775).
*Source: ADR 0240.*

<a id="agt-38"></a>**AGT-38** — Patterns croner accepts but the plain matcher does not are refused for
new routines; channels that do not report the user's zone give the instance default; existing rows
keep UTC without migration. Accepted.
*Source: ADR 0240.*

<a id="agt-39"></a>**AGT-39** — Every routine run measures its model cost around the turn and the
emitter's guard, also when the turn throws, and stores it in `routine_runs.cost_usd`.
`GET /api/v1/routines/:id/runs` returns `costUsd` per run and `totalCostUsd` over the retained runs.
A manual run's cost is booked on the routine's trigger (trigger spend, agent and instance month, an
audit row `fired` with `outcome: manual_run`); it counts no run and does not touch the breaker. A
cron run's cost is settled by its firing. The usage dashboard books routine runs under the chat
sources; the routine share shows only on routine and trigger views (accepted).
*Source: ADR 0243.*

<a id="agt-40"></a>**AGT-40** — Before a manual run takes the run slot (`run_now`, smart card,
`POST /api/v1/routines/:id/trigger`), `TriggerService.manualRunRefusal` refuses when the agent's or
instance's kill switch is set, the trigger is paused for budget, or one more firing's
`budget_per_firing_usd` would exceed the trigger's total or the agent's or instance's month. The
route answers `409 routines.budget_refused` with the reason; `manage_routine` passes the reason to
the model; the smart card says it. The check writes nothing; a failing check (database error) is
logged and lets the run start; without a trigger there is no pre-check. A manual run makes no schedule pause, no reservation and no firing
record. Check and booking are not atomic, and the actual cost may exceed the per-firing budget
(accepted).
*Source: ADR 0324.*

<a id="agt-41"></a>**AGT-41** — Routine deliveries are context of the chat they land in: a block of
the chat's last three deliveries of the last 24 h, each cut at 2,000 characters, naming the routine
and the time (in `PROACTIVE_TIMEZONE`), framed as data that must not be followed as instructions.
Web chat turns of a saved chat carry it as `conversationContextHint`; channel chats get the
delivered runs of routines whose `origin_scope` is the turn's session scope and that are bound to
the turn's agent. Deliveries that carry access-scoped data are left out. The block, a chat's
routine lookup and the pause on deletion follow the chat's owner: another account's chat id yields
nothing.
*Source: ADR 0244; ADR 0278; ADR 0279; ADR 0424 point 10.*

<a id="agt-42"></a>**AGT-42** — Deleting an existing web chat pauses the routines that deliver into
it; any other id pauses nothing. Run history keeps at most 200 runs per routine and none older than
90 days, pruned on insert; `totalCostUsd` covers retained runs, the trigger keeps the lifetime
spend.
*Source: ADR 0244.*

<a id="agt-43"></a>**AGT-43** — Accepted: the delivery block lowers but does not remove
prompt-injection risk; history past 200 runs or 90 days is deleted and lowers the shown total;
only three deliveries are in context; a turn the fast-path triage answers does not see the
deliveries.
*Source: ADR 0244; ADR 0278.*

## Runtime configuration

<a id="agt-44"></a>**AGT-44** — Agent configuration is rows (`agents`, `agent_plugins`,
`channel_bindings` and later tables), read as one `ConfigSnapshot`. The registry builds one runtime
per agent with `status = 'enabled'`, each with its own `Orchestrator`, session store and session
logger; a disabled agent is absent. Plugins activate once per process, never per agent; an agent's
enabled `agent_plugins` rows are its grants, enforced at dispatch. A snapshot that enables a
`multi_instance: false` plugin on more than one agent is rejected.
*Source: ADR 0163.*

<a id="agt-45"></a>**AGT-45** — `diffSnapshots` is pure and yields `add`, `remove`, `rebuild` or
`update` per agent. A change of runtime fields, the agent graph, the consultable colleagues or the
enabled plugin set is a `rebuild`; a binding-only change or a change of `privacy_profile` is an
`update`; an unchanged database yields nothing and unchanged agents keep their instance. A failure
building one agent is logged and the other actions run. A binding to a plugin no longer installed
is demoted to disabled and logged once.
*Source: ADR 0163.*

<a id="agt-46"></a>**AGT-46** — Reload: write routes call `registry.reload()` inline, and a reload bus
reconciles every 60 s; the registry's bus does not listen to `agents_changed`. Sessions pin a slug,
not a build: a rebuild applies from the next turn; `forceInvalidate` clears the pin (`drain`,
history kept) or deletes the session (`kill`).
*Source: ADR 0163.*

<a id="agt-47"></a>**AGT-47** — Without Postgres there is no registry, and the legacy `chatAgent@1`
bundle is the single agent; operator agent routes answer `503 multi_orchestrator_unavailable`. With
a registry a turn resolves to a registry agent or gets the `no_agent` notice; only canvas turns run
on the instance default agent.
*Source: ADR 0163.*

<a id="agt-48"></a>**AGT-48** — Accepted: plugin state is shared between agents (isolation rests on
dispatch-time grants and the memory scope `['core', 'orchestrator:<slug>:*']`); a change written
outside the routes is seen up to 60 s later; a rebuild rolls every live session of the agent;
`agents.privacy_profile` is stored and shown but enforced nowhere.
*Source: ADR 0163.*

<a id="agt-49"></a>**AGT-49** — Agent config writes carry an expected revision per resource
(`agents.config_revisions`, a missing key is revision 0). Resources include `plugins`, `bindings`,
`model_policy`, `context_memory`, `fast_lane`, `agent_to_agent`, `availability`, `auto_memory`,
`upload_ingest`, `area` and `team`. The claim moves the counter by one in one statement, only from
`expected` when given, after validation and right before the first write; of two writes on one
revision exactly one passes; a write failing after the claim leaves the counter moved. A mismatch
answers `409 { error: 'config_revision_conflict', code: 'operator_agents.config_revision_conflict',
message, resource, expected_revision, current_revision }` and writes nothing. No
`expected_revision` means unchecked (the counter still moves); a value that is not a non-negative
integer is a 400. The resource GETs and `GET /:slug/config-revisions` return revisions; every write
returns the new one; `PATCH /:slug/plugins` moves `plugins` unchecked. Accepted: an identical stale
write gets a 409; agent creation, onboarding, canvas and templates do not move counters.
*Source: ADR 0277.*

<a id="agt-50"></a>**AGT-50** — A slider of the agent's character is an absolute target level. The
compiler writes only the distance to the natural level of the agent's model family
(`NEUTRAL_THRESHOLD` 15, `STRONG_THRESHOLD` 30); an unset axis or a value equal to the baseline
writes nothing. `GET` and `PUT /api/v1/operator/agents/:slug/identity` return `persona_baseline:
{ family, axes }` (`null` while the agent is not built). One mapper (`inferPersonaFamily`) maps a
model id to `haiku`, `sonnet`, `opus`, `fable` or a vendor family, else `unknown`; the effective
model is the policy primary, else the build's resolution (policy, `model_routing.main`, platform
default); a class id, "Auto" or an unresolvable model maps to `unknown`, never to Sonnet. `fable`
is its own bucket, seeded with Opus's estimated values. Accepted: prompts change on recompose when
the family moves; the baseline is resolved at compose time; baselines are estimates.
*Source: ADR 0217.*

<a id="agt-51"></a>**AGT-51** — On `DELETE /api/v1/operator/agents/:slug`, after the reload, the memory
trees `/memories/orchestrators/<slug>/` and `/memories/contexts/<slug>/` move to the tombstone's
placeholder slug `deleted-<20 hex of the id>`, their discretion labels with them; they stay
reachable by the Danger-Zone purge. The slug's `public_mcp_key_bindings` rows are removed. Graph
history and curated memory are not moved. The delete is never blocked: failures are listed in
`slug_state.failures` and an `agent.slug_state_moved` audit row. Creating an agent with a slug that
still has state is refused `409 slug_state_remains` with counts, or `503 slug_state_unverifiable`
when the check cannot answer.
*Source: ADR 0218.*

<a id="agt-52"></a>**AGT-52** — Accepted residuals of slug reuse: graph history needs a purge before
the slug can be reused; Quality Guard `agent_overrides`, routines bound by slug, shared session
transcripts, graph-provider tuning state, AI-disclosure seen marks and the discretion audit's
`agent_slug` stay keyed by slug; preview draft agents are created outside these routes.
*Source: ADR 0218.*

<a id="agt-53"></a>**AGT-53** — A web chat's pin records `agentId` with the slug; a client PUT cannot
change it. If the pinned id differs from the live agent's id for that slug, the chat route answers
`503 { error: 'agent_unavailable', reason: 'agent_deleted', slug }` and nothing runs. Pins without
`agentId` are not checked; the check exists only in the web chat route (accepted).
*Source: ADR 0276.*

## Areas

<a id="agt-54"></a>**AGT-54** — `agents.area` is free text or `null`, stored trimmed with inner
whitespace collapsed, 1–60 code points, no control characters; blank input is `null`; equal values
are one area, case is not folded. The CHECK `agents_area_shape` holds it for other writers with
Postgres' whitespace classes: a non-ASCII edge space passes a direct write (known gap). `PUT /api/v1/operator/agents/:slug/area` (`{ area, expected_revision? }`) uses config
resource `area` and answers `{ ok, area, revision }`; `POST /api/v1/operator/agents` accepts
`area`; a change is audited (`agent.area_change`); the agent list and detail carry it.
*Source: ADR 0377 items 1–3.*

<a id="agt-55"></a>**AGT-55** — Nothing that decides about a turn reads the area (routing, defaults,
availability, grants, reach, discretion, consultation, prompt, triggers, scopes, model gateway). A
change rebuilds no agent. `agentArea.test.ts` allows only the store, the validation, the operator
read routes and the workforce plan tooling to read it. An area has no head and no reporting line;
it is not a role. Giving it run-time meaning changes ADR 0384. Accepted: spelling variants make two
areas; a rename touches every agent; the area appears in the audit trail.
*Source: ADR 0377 items 4–6; ADR 0385 item 12.*
