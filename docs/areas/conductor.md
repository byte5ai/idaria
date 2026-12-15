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
`already_resolved`. An await whose run is not parked on its step yet is `409 conductor.await_not_ready`: nothing is
recorded and the same answer is accepted once the run is parked. Accepted: two conventions coexist (Conductor 400 for a malformed id, admin users and routines 404);
a client relying on `204` for an unknown endpoint gets `404`.
*Source: ADR 0038.*

<a id="con-74"></a>**CON-74** — An administrator step commits its rows and its `admin_audit` row in one transaction
or not at all; a failed audit write rolls the change back and the route answers `500`. This covers incident
acknowledge, group create, relabel, delete and member changes, template submit, approve and reject, and webhook endpoint
and subscription create, status, payload scope and delete (the row read under `FOR UPDATE` inside the step). A run
cancel (flag, closed awaits, lease, step record; also when the driver finds the flag right after it parked), an
answered await (responses, close, lease, step record) and an expired await (close, lease, step record) are one step
each. Each locks the run row first, then the await, then writes the step row: the one that gets the run finishes, the
other finds the await closed or the run ended and writes nothing, and two answers to a `quorum: 'all'` await see each
other. One exception: a cancel after an expiry whose fallback left the run `running` sets the cancel flag, which the
driver honours at the next step boundary. An answer and an expiry read the run under that lock: until the run is parked
on the await's step neither writes (the await stays open), both use the parked context, and a parked run that carries a
cancel flag is ended by either with the cancel step instead (the answer is refused as not pending). When the driver's
cancel step after a park fails, the await worker's next tick completes the flagged `waiting` run with the same step; it
takes the run lock without waiting and leaves a held run to the next tick. Run-ended and the driving of the following steps run only after the commit. A group's membership is judged and
stamped with the wall clock read after the group lock (`clock_timestamp()`, not the transaction's `now()`), so a
removal committed while the step waited for the lock counts. Group-change listeners fire after the commit. Vault keys are
outside the transaction: a new secret is written before the step and deleted again when it fails, but kept when the
step's commit outcome cannot be read (the row may exist; the route answers `500`); a deleted object's
keys are removed after the commit (a failure there is logged and the delete stands); an endpoint rotation writes its
audit row inside its lock transaction before the current key is swapped, and a refused rotation puts both vault keys
back under that lock, so a failed write leaves the sender's secret and an earlier rotation's grace secret working. A
`COMMIT` that does not confirm after the swap is settled under the lock again: rolled back (a `ROLLBACK` tag, or
`txid_status` says aborted) puts both keys back unless a later rotation replaced them, committed returns the new secret.
Putting keys back is tried three times, only under the lock; when it still fails the route answers `500
conductor.webhook_rotate_restore_failed` instead of a plain failed rotation. Accepted: then, and when the outcome cannot
be read (database unreachable), the current key may hold a secret nobody was shown until the administrator rotates again. A subscription rotation changes only the vault: its audit row follows it and a failure is only logged.
Accepted: a discussion start (`POST /conductors/discussions`) creates and starts its run in one call and is not one step.
Tested by: `test/conductorWebhookEndpointStore.test.ts` › a COMMIT answered with ROLLBACK puts both signing keys back · a rolled-back rotation whose lock cannot be taken again is reported as not restored, not as a rollback · a rolled-back rotation whose keys the vault refuses to take back is reported as not restored · keeps the endpoint secret: the row may be there · keeps the subscription secret: the row may be there · a COMMIT that throws on a transaction that did commit hands out the new secret · `test/conductorAdminTransaction.pg.test.ts` › a rotation whose COMMIT is lost is settled by what the transaction did · an expiry that reaches the run before the driver parked it waits, then checkpoints the parked context · the recovery passes over a flagged run whose row another step holds and completes it on a later pass · an answer that reaches the run before the driver parked it is refused, then checkpoints the parked context · a deadline on a flagged parked run closes the await as cancelled, not as timed out · an answer to a flagged parked run ends the run as cancelled and records no response · `test/conductorCancelAndStrictApproval.test.ts` › finalizes the run once: awaits closed, one cancellation step, run-ended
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

<a id="con-42"></a>**CON-42** — `POST /api/hooks/:endpointId` has no session auth: the per-endpoint HMAC
(`X-Webhook-Signature: sha256=<hex>` over the raw body, or for a timestamped request the scheme in [CON-4](#con-4),
`crypto.timingSafeEqual`) is the authentication. The body is
read by `express.raw` with a function type matcher (any or no `Content-Type` verifies; limit 256 KB). Order: kill switch,
timestamp checks ([CON-44](#con-44)), endpoint and secrets read, then signature; an unknown endpoint and a wrong secret
answer the same `401 webhook.bad_signature`. One transaction then claims the delivery id (`X-Webhook-Delivery-Id`, else a server-minted
id: no dedupe) and enforces the per-endpoint rolling-minute cap (`CONDUCTOR_WEBHOOK_MAX_DELIVERIES_PER_MINUTE`, default
60; over it `429 webhook.rate_limited`, no row written). A duplicate answers `200 { outcome: 'duplicate' }`; a claimed
delivery ends with one outcome unless `emit` or `setOutcome` throws (500, row stays `received`, a retry within 30 s is
`duplicate`): `disabled`, `invalid_payload` (not JSON; a non-object body counts as `{}`),
`no_subscribers` (all 200) or `started` (202, `startedRuns`). The event goes to `ConductorEventRouter.emit(eventId,
payload, 'webhook:<endpointId>')`, which starts workflows with an `event` or `webhook` trigger on that id alike. Before
wiring the route answers `503 webhook.not_ready`.
Tested by: `test/conductorWebhookInbound.test.ts`, `test/conductorEventRouterWebhookTrigger.test.ts`
*Source: ADR 0041.*

<a id="con-43"></a>**CON-43** — In the inbound ledger (one row per endpoint and delivery id) only `disabled` is redeliverable
(`REDELIVERABLE_OUTCOMES`): `claim()` hands that row out again and a successful redelivery overwrites it, so `disabled`
(endpoint off) stays until the sender redelivers. A refusal still takes a rate-limit slot (`received_at` reset); redelivering a
refused id is never throttled. `started`, `no_subscribers` and `invalid_payload` are terminal. A row still `received`
after 30 s (`IN_FLIGHT_CLAIM_STALE_MS`) is an abandoned claim a retry with the same id may take over.
*Source: ADR 0041.*

<a id="con-44"></a>**CON-44** — `X-Webhook-Timestamp` is unix seconds; malformed or outside the tolerance is `401
webhook.stale_timestamp`, absent under `CONDUCTOR_WEBHOOK_REQUIRE_TIMESTAMP=true` `401 webhook.timestamp_required`,
timestamped without a delivery id `401 webhook.delivery_id_required`, all before any endpoint lookup. A timestamped
request verifies only under the timestamped scheme. During a grace the previous secret (vault key
`webhook-endpoint/<id>/secret.previous`) verifies through the same constant-time compare; which secret matched is never
reported. A lapsed previous secret never verifies; it is cleaned lazily by the next verification of that endpoint, best effort
(failures suppressed; column `NULL`, vault key deleted) under the rotation's lock
(`pg_advisory_xact_lock(1707, hashtext(endpointId))`), re-checking `secret_previous_until <= now()` inside it; concurrent
rotations of one endpoint chain. `?immediate=true` deletes the old key instead of parking it.
Tested by: `test/conductorWebhookInbound.test.ts`, `test/conductorWebhookEndpointStore.pg.test.ts`
*Source: ADR 0041.*

<a id="con-45"></a>**CON-45** — Endpoint and subscription secrets live only in the vault (namespace `core:conductor`):
`conductor_webhook_endpoints` and `conductor_webhook_subscriptions` have no secret column, a graph never holds one, and
a secret is returned once, in the create (`201 { endpoint|subscription, secret }`) or rotate answer, never by list or
get. An endpoint answer carries `inboundUrl`, built from `CONDUCTOR_WEBHOOK_PUBLIC_BASE_URL`, else `PUBLIC_BASE_URL`.
Tested by: `test/conductorWebhookEndpointStore.test.ts`, `test/conductorWebhookRoutes.test.ts`
*Source: ADR 0041.*

<a id="con-46"></a>**CON-46** — Outbound events are `run.completed`, `run.failed`, `run.cancelled`
(`CONDUCTOR_WEBHOOK_EVENTS`), one per terminal status; subscribing to another event is `400 conductor.invalid_input`
(the column stays free text). The payload is `{ runId, status, workflowSlug, workflowName, triggerKind, context |
contextOmitted, errorCode, errorMessage }`, signed in `x-idaria-signature`. The first attempt runs inline after claiming
the row; `ConductorWebhookRetryWorker` retries due rows across restarts: 6 attempts by default, backoff 30 s doubling,
capped at 30 min. `last_error` is one line of at most 500 characters including the error's cause chain; each failed
attempt logs a line; an attempt whose secret is missing or unreadable, or a retry whose subscription is disabled or unreadable when due (the inline attempt uses the subscription as listed), is abandoned (row `exhausted`,
`attempts` + 1, log line `abandoned`; re-enabled before that, it is sent); deleting a subscription cascades to its delivery rows. A partial unique index on (`subscription_id`, `run_id`) allows one delivery per run; payload redaction
keeps `runId` for it.
*Source: ADR 0041.*

<a id="con-47"></a>**CON-47** — Both outbound paths (the dispatcher and `webhook.post`) send through `webhookOutbound.ts`:
`assertOutboundUrlAllowed` refuses a literal private, loopback, link-local or metadata address before DNS, and a guarded
undici `Agent` re-checks the resolved address at connect. A subscription URL is checked at create (`400`); a hostname
resolving to a private address passes there and fails at connect. Redirects are followed by the kernel hop by hop
(`MAX_REDIRECT_HOPS` 10, one timeout for the chain), each hop checked before anything is sent to it; 307/308 repeat the
signed POST, 301/302/303 turn it into a GET without body. The response body is read in full; only its first 65,536 UTF-16 code units are kept; a failed
body read keeps none, and the status alone decides (2xx is success).
Tested by: `test/conductorWebhookRedirect.test.ts`, `test/ssrfGuard.test.ts`, `test/conductorWebhookPostAction.test.ts`
*Source: ADR 0041.*

<a id="con-48"></a>**CON-48** — `GET /api/v1/admin/conductors/webhooks/posture` reports the kill switch and the windows from the values
handed to the inbound router and the retention sweep, and answers 200 also unwired (`{ posture: { inboundEnabled: false,
configured: false } }`); without Postgres the Conductor administrator router is not mounted and the route is 404. The boot
log states whether inbound webhooks are enabled. Endpoint and subscription mutations read the row first; a failed read is
`500` before anything changes, and the delete's audit row carries fields of the row as read (endpoint: `eventId`, `enabled`;
subscription: `url`, `event`, `enabled`). The audit write is best effort: a
failure is logged and the mutation stands.
Tested by: `test/conductorWebhookRoutes.test.ts`, `test/webhookChangeAudit1707.test.ts`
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
