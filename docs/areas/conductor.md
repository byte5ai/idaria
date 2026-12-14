# Conductor — rules (channel triggers, administrator routes, webhooks, event ids, previews, actions, discussions)

<!-- Part 1 of the conductor spec; the parts are conductor.md and the files conductor-*.md beside it. Paths are
relative to `kernel/` unless they name another top folder. -->

**Code:** `src/conductor/` (`eventRouter`, `channelBotOwnership`, `routes`, `webhookRoutes`, `webhook*`, `realStepEffects`,
`runExecutor`, `mcpActionInvoker`, `webhookPostAction`, `sayService`, `discussionService`, `discussionHere`, `peerPolicy`),
`src/routes/conductorWebhooksInbound.ts`, `packages/conductor-core`

## Channel-triggered workflows

<a id="con-1"></a>**CON-1** — A channel event starts only workflows whose agent steps all run as the addressed agent.
`ConductorEventRouter` resolves the addressed agent from the payload's `botId` with the step rule's owner resolution
(provisioned identity, else the configured default bot through the chat binding, then fallback); a workflow with
an agent step of any other agent is not started, and the router logs workflow, addressed agent and step agents and
returns it in `skippedWorkflows`. Channel events are today the `teams.` prefix; non-channel events, events without
`botId`, bots resolving to no active agent and a failing lookup start the run, and the step rule
(`assertChannelOriginAllows`, the second line for resumed runs and other start paths) refuses it with its reason: the
addressed bot's agent runs or nothing runs. Accepted by the owner: a workflow with a branch that never reaches its foreign
agent step is not started either (every agent step of the graph is checked).
*Source: ADR 0028; ADR 0435.*

## Administrator routes

<a id="con-2"></a>**CON-2** — `createConductorRouter` guards `runId`, `awaitId`, `workflowId` and `subscriptionId` with
`requireUuidParam('conductor.invalid_input', 400)`, before any store call and before the `503
conductor.webhooks_unavailable` branch; slug-shaped template ids are not guarded. Endpoint and subscription `status`,
`DELETE` and `deliveries` read the row first and answer `404 conductor.not_found` for an unknown id. An unknown await is
`404 conductor.not_found`, a closed one `409 conductor.await_not_pending`; the approve/reject card path maps both to
`already_resolved`. Accepted: two conventions coexist (Conductor 400 for a malformed id, admin users and routines 404);
a client relying on `204` for an unknown endpoint gets `404`.
*Source: ADR 0038.*

<a id="con-42"></a>**CON-42** — An administrator step commits its rows and its `admin_audit` row in one transaction
or not at all; a failed audit write rolls the change back and the route answers `500`. This covers incident
acknowledge, group create, relabel, delete and member changes, template submit, approve and reject, and webhook endpoint
and subscription create, status, payload scope and delete (the row read under `FOR UPDATE` inside the step). A run
cancel (flag, closed awaits, lease, step record; also when the driver finds the flag right after it parked), an
answered await (responses, close, lease, step record) and an expired await (close, lease, step record) are one step
each. Each locks the run row first, then the await, then writes the step row: the one that gets the run finishes, the
other finds the await closed or the run ended and writes nothing, and two answers to a `quorum: 'all'` await see each
other. Run-ended and the driving of the following steps run only after the commit. A group's membership is judged and
stamped with the wall clock read after the group lock (`clock_timestamp()`, not the transaction's `now()`), so a
removal committed while the step waited for the lock counts. Group-change listeners fire after the commit. Vault keys are
outside the transaction: a new secret is written before the step and deleted again when it fails; a deleted object's
keys are removed after the commit (a failure there is logged and the delete stands); an endpoint rotation writes its
audit row inside its lock transaction before the current key is swapped, and a refused rotation puts both vault keys
back under that lock, so a failed write leaves the sender's secret and an earlier rotation's grace secret working. A subscription rotation changes only the vault: its audit row follows it and a failure is only logged.
Accepted: a discussion start (`POST /conductors/discussions`) creates and starts its run in one call and is not one step.
*Source: ADR 0482.*

## Webhooks

<a id="con-3"></a>**CON-3** — Outbound context is opt-in: `conductor_webhook_subscriptions.include_context` (default
`false`, existing rows too); the payload is projected per subscription before the delivery row is written
(`contextOmitted: true` instead), by one projection shared with the reconciliation pass; a run whose labels fail the
integration check gets the context-free projection whatever the flag says. Stored payloads are redacted to `{runId,
status, redacted}` after 30 days and terminal rows deleted after 180 days; `pending` rows are neither; both windows clamp to
at least 2 days. Nine administration actions write `admin_audit` with url, event, enabled state and payload scope, never a
secret or payload; an unknown id is `404` and not audited, but a call setting the value it already has is audited. Outbound deliveries sign the body alone.
*Source: ADR 0041; ADR 0438.*

<a id="con-4"></a>**CON-4** — Inbound: a sender may stamp `X-Webhook-Timestamp`, checked both ways (tolerance default 300 s)
before any endpoint lookup; a timestamped request is signed over `<timestamp>.<delivery id>.<raw body>` and needs
`X-Webhook-Delivery-Id`. The bare-body scheme stays open until
`CONDUCTOR_WEBHOOK_REQUIRE_TIMESTAMP=true` (default `false`). Rotation keeps the old secret valid until
`secret_previous_until` (default grace 3,600 s); `?immediate=true` drops it; rotation and cleanup serialise on a
per-endpoint advisory lock in their own namespace, never blocking the delivery claim. With
`CONDUCTOR_WEBHOOKS_ENABLED=false` the inbound route answers `503 webhook.inbound_disabled` before any lookup; `GET
/conductors/webhooks/posture` reports it and the windows. The inbound delivery-id ledger has no retention. Accepted:
subscriptions stop sending context until an administrator opts in; replay protection is off until every sender stamps;
stored context is cleared by the 30-day window, not backfilled.
*Source: ADR 0041.*

## Event ids

<a id="con-5"></a>**CON-5** — Event ids belong to the sender; the catalog only suggests. `validate()` reports an event id no
known ref matches as the warning `unmatched_event_ref`; a missing `eventId` on an `event` or `webhook` trigger is the error
`unknown_event_ref`. Template `resolve` answers `200 { graph, warnings? }` and `instantiate` `201 { workflow, version,
warnings? }`, the envelope of `POST /conductors`. Ref-slot values are trimmed before publish (blank is missing). The
suggestions are the plugin catalog plus the inbound endpoints' event ids; `GET /conductors/events/catalog` adds
`endpointEvents`, degrading to the plugin catalog when the endpoint read fails. Accepted: a typo publishes with a warning.
*Source: ADR 0042.*

## Previews

<a id="con-6"></a>**CON-6** — A draft preview runs agent steps as tool-less turns: `StepMeta.preview` makes `RealStepEffects`
run the agent turn with `toolsOff` and without a session scope (no transcript row, no graph turn), with no typing
indicator and no `say`; no discretion egress check runs and no decision is recorded; labels stay in memory. The step result
carries `previewed: true` (and `say: 'skipped_in_preview'`); a throwing agent step is the preview's typed failure reason,
not a 500; a preview runs at most 25 agent steps, then `max_steps_exceeded`; action steps stay stubbed. Accepted: every
preview with agent steps costs model calls; answers needing tool data differ from live ones; the flag fails open for a
`StepEffects` that ignores it (only the real one and the stub exist).
*Source: ADR 0043; ADR 0438.*

## Action steps

<a id="con-7"></a>**CON-7** — An action is a string id in `step.actionId` from one flat catalog: plugin deterministic-action
tool names, the built-in `webhook.post`, and `mcp:<serverId>:<toolName>` (the server id is a uuid, so the first two
colons delimit). A run has no acting user, so only MCP servers with sign-in mode `service` (`signInMode === 'service'`) are callable (allowlist;
`per_user` and unknown values fail closed), never a `pluginOnly` server; the invoker applies the agent runtime's
scan-verdict and disabled-server gate and resolves the server per call; the catalog offered to builder and designer uses
the same gate. `webhook.post` posts to an administrator URL behind the shared SSRF guard (at most 20 headers of 4,096
characters, excess dropped; a 256 KB body), never wired to vault secrets; a non-2xx answer is `{ ok, status }` and the
default postcondition (`ok` true) makes it `unmet`; a step's own postcondition replaces it; a guard rejection, oversized
body or transport error throws (`effect_threw`); a throwing action step takes its fallback like an unmet postcondition
(the third throw of the same step ends the run `failed`), and without a fallback the run ends `failed`. Action results are
plain data in the run context; `input` strings are interpolated per call, keys never. Unknown action ids stay in a builder
draft as "integration missing" placeholders. Accepted: workflows cannot call per-user MCP servers and actions run with
administrator authority whoever triggered the run; only `webhook.post` has a default postcondition; action ids are untyped.
*Source: ADR 0125; ADR 0419; ADR 0418.*

## Agent discussions

<a id="con-8"></a>**CON-8** — `Step.say` publishes an agent step's answer into the run's chat, from
`ctx.chatId` (never in the graph), capped at 4,000 characters, with fenced `json` verdict blocks stripped. The
transcript is the bus: each utterance is appended to `ctx.transcript` (40 entries, rendered text at most 12,000
characters trimmed from the front), also when delivery failed, and the next prompt interpolates `{{ctx.transcriptText}}`;
both keys are executor-owned and stripped from start payloads; the pattern tells speakers to treat the transcript as data.
The floor is run-derived: the chat's ephemeral attachment must belong to this run's workflow; a lookup failure or
none refuses (`no_attachment`), another workflow's refuses (`foreign_workflow`), a `pending` row refuses
(`foreign_pending`). The discussion start binds its claimed row to its own workflow after the workflow is created and
before its run starts; a bind that does not take refuses the start, and a run that then fails to start releases the
row. One chat hosts one discussion (`409
conductor.discussion_chat_busy`). A dry run or preview never speaks. An agent posts only through its own bot, or
the default bot when that resolves to it; otherwise `no_identity`; no speaker prefix, no borrowed bot. Every say outcome is
recorded on the step (`said`, `sayError`); a failed delivery never fails the run, except `not_granted`.
Tested by: `test/conductorSayStep.test.ts` › #2880 — refuses a pending attachment: the claiming discussion binds it before its run starts · refuses when the chat belongs to ANOTHER workflow; `test/conductorDiscussion.test.ts` › #2880 — binds the floor to its own workflow before the run starts · #2880 — refuses the start when the bind does not take, and starts no run · #2880 — releases the bound floor when the run fails to start
*Source: ADR 0126.*

<a id="con-9"></a>**CON-9** — Every start path checks that each participant has an identity (`400
conductor.discussion_agent_has_no_identity`), the peer gate of each (the agent's `agent_to_agent` switch and an enabled
`agent_channel_policies` row for that chat; an unreadable store answers false) and mutual consultation grants of every
pair (`403 conductor.discussion_not_granted` / `conductor.discussion_peer_disabled`; a failed lookup refuses); the chat
start and the administrator route `POST /conductors/discussions` both require the bot each participant speaks as (its
own, or the default bot when that resolves to it) to be present in the chat (`teams_chat_refs` for Teams;
`400 conductor.discussion_agent_not_present`; a failed lookup refuses), checked in the discussion service before the
floor is claimed; identity and presence are both resolved for that chat. A start that fails gives back only the chat
reservation it took (by its process id), never a concurrent start's; another start's discussion reservation is
replaced only when it is older than 2 minutes (a dead start), otherwise the new start is refused. `conductorDiscussions@1` takes neither a
chat nor an opener: the kernel derives both from the inbound turn, and outside a channel turn the start is
refused. A discussion run is marked `authorization: 'mutual_consultation_grants'`; before every contribution the
speaker's peer gate and grants are checked again (`peer_disabled`; a missing grant ends the run). The same gate
filters the roster an agent sees (`chatPeerAgents@1`: caller and each peer must pass). The floor rotates
through `ctx.participants`; a speaker ends it by declaring `converged`; `ctx.maxTurns` defaults to 16 (2–40); the scaffold
lives 2 hours. Administrators see and stop running discussions in the execution view; the workflow library hides them.
Accepted: in practice Teams only; one discussion per chat, and a stale scaffold blocks the chat until its TTL or
an administrator stop; the transcript is continuous where the chat missed a turn.
Tested by: `test/conductorDiscussion.test.ts` › #2881 — REFUSES to start when a participant's bot is not in the chat · resolves each identity for this chat, so a default bot bound to the chat speaks for its agent · #2881 — a failed presence lookup refuses the start · #2881 — an agent speaking through the configured default bot counts as present when that bot is; `test/conductorDiscussionRoutes.test.ts` › #2881 — answers 400 naming the agent whose bot is not in the chat; `test/executionKernelSeams.test.ts` › an in-flight start keeps its reservation: the second start is refused, and the first binds and holds it · replaces only a stale discussion reservation, releasing it by its own process id
*Source: ADR 0126 (with errata).*
