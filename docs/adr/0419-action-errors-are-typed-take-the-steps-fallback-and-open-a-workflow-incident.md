# 0419 — Action errors are typed, take the step's fallback, and open a workflow incident

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (gap L10: a scheduled run that fails tells nobody)
- **Supersedes:** one point of
  [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md): "A refusal
  is reported, not thrown … a throw would end the run before the engine could take an error
  path". From this record on a throwing action step takes its fallback. The rest of ADR-0125
  stands, the default postcondition of `webhook.post` included.

## Context and Problem Statement

A workflow that runs on a schedule calls services nobody watches: an MCP server whose sign-in
expires, a plugin action that reads a business system. Three things go wrong today when such a
call fails:

- **The cause is lost.** The MCP call knows why it failed (`auth_required`, `failed`,
  `blocked`, `tool_error`, `input_required`, `outcome_unknown`,
  [ADR-0206](0206-unattended-mcp-callers-get-typed-outcomes-and-start-no-interaction.md)), but
  the action throws a text, and the run ends with `effect_threw`. A plugin action throws
  without any type.
- **The graph's error path is skipped.** A throwing action ends the run `failed` at once; the
  step's `fallbackTransitionId` is never taken. ADR-0125 names this as a limit and works around
  it for `webhook.post` only.
- **Nobody learns of it.** The failure is a row in the run history of one workflow. No list
  shows it, no operator is told; a scheduled start that fails before a run exists leaves only
  a log line. A process can be dead for weeks.

How does a failed action say why, where does the run go, and how does an operator see that an
unattended workflow needs them?

## Decision Drivers

- The remedy depends on the cause: "sign in again" is not "the service is down" is not "the
  plugin has a bug". The operator surface must be able to tell them apart without reading
  text.
- The fallback transition is the graph's error path
  ([ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md)); a failure that
  cannot reach it makes every workflow's error handling decorative.
- The engine stays pure: it decides from a step result and a postcondition outcome, it does
  not catch.
- A stored cause is redacted and truncated
  ([ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md), #1699); status is
  read from typed fields, never parsed from text (ADR-0206).
- An unattended failure must stay visible until someone has seen it and until the workflow has
  run clean again, and it must survive a restart.
- No message to people is sent by this mechanism: who would get it and through which channel
  is a decision of its own.

## Considered Options

Cause:

- **E1a — New codes in `ConductorRunErrorCode`** plus a derived category
- **E1b — Keep `effect_threw`, put the MCP status into `detail`**

Where the run goes:

- **E2a — A throwing action takes the step's `fallbackTransitionId`**
- **E2b — A new field `errorTransitionId`**
- **E2c — Leave the run failing, only report it**

Visibility:

- **E3a — A stored incident per workflow**, shown by the operator UI
- **E3b — Derive "has a problem" from the last run**
- **E3c — Push a message to an operator**

## Decision Outcome

Chosen: **E1a**, **E2a**, **E3a**.

### The cause of a failed action is a code

`ConductorRunErrorCode` (`middleware/src/conductor/runError.ts`) gains:

| Code | When | Category |
|---|---|---|
| `action_auth_required` | the service wants a new sign-in or credential (MCP `auth_required`) | `auth` |
| `action_unreachable` | the service could not be reached (MCP `failed`; an MCP call that threw without a status) | `unreachable` |
| `action_outcome_unknown` | the request reached the service and no answer came back (MCP `outcome_unknown`): it may have taken effect | `unreachable` |
| `action_refused` | the call did not go out or was not allowed (MCP `blocked`, `input_required`; server missing, disabled, not service-delegated, denied by the scan policy; no action registered under the id) | `refused` |
| `action_tool_error` | the service answered with an error (MCP `tool_error`) | `service` |
| `action_plugin_error` | a plugin's action threw without naming a cause | `plugin` |
| `action_result_invalid` | an action's result does not match its declared shape ([ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md)) | `plugin` |
| `start_failed` | a scheduled start failed before a run existed | `workflow` |

- **Typed at the source.** The MCP action throws `McpActionError` with the call's status; an
  action the host cannot run throws `ActionUnavailableError`. The executor reads `name` and the
  status field, never `instanceof` across packages and never the message.
- **A plugin action names its cause.** A plugin throws `ConductorActionError`
  (`@idaria/plugin-api`, from the release that carries this record) with one of `auth_required`, `unreachable`, `refused`,
  `tool_error`; the kernel reads it with `conductorActionErrorCode(err)` and maps it to
  `action_auth_required`, `action_unreachable`, `action_refused`, `action_tool_error`. Any
  other throw of a plugin action is `action_plugin_error`. A plugin that wraps an MCP server
  thus reports an expired sign-in as what it is. Reading a thrown value never fails the
  executor: a value whose `name` or `code` cannot be read (a throwing getter) names no code.
- **Unchanged codes.** A blown step budget stays `step_timeout`. A throw of `webhook.post`
  (guard rejection, oversized body, transport error) stays `effect_threw`; its non-2xx answer
  is still a result with a default postcondition (ADR-0125). Agent steps are not touched: an
  agent turn reports its own failure
  ([ADR-0404](0404-a-non-streamed-turn-fails-with-a-reference-and-reports-committed-tools.md)).
- **A category is derived, never stored.** `runErrorCategory(code)` maps every code of the
  vocabulary to one of `auth`, `unreachable`, `refused`, `service`, `plugin`, `timeout`,
  `human`, `workflow`, `step_failed`, `internal`, as an exhaustive record. The operator
  surface picks its wording and its remedy from the category; a re-classification needs no
  data migration.
- **Foreign text stays out of the run.** A cause has two texts, and they go to different
  places:
  - The **run context** (`steps.<id>.error.message`, below) carries the kernel's own fixed
    sentence for the code and nothing else. A run context is read by later steps, agent steps
    and so models included, and through templates by people; the error text of an outside
    system (names, addresses, tokens in URLs) must not travel there. An error path branches on
    `code` and `category`.
  - The **step row and the incident** carry the message for the operator's detail view. Every
    action failure message (an MCP call's `result.text`, a plugin's `ConductorActionError`
    sentence or plain exception, a `webhook.post` transport error, a failed scheduled start)
    is bounded like a channel plugin's failure text
    ([ADR-0406](0406-a-channel-plugin-reports-a-failure-as-a-code-and-a-fixed-sentence.md)):
    credentials redacted, one line, at most 300 characters, and replaced by the kernel's
    sentence when it is exception-shaped or carries a URL, a credential or an HTML page.
  - The MCP status is read only from an MCP action's error and only when this build maps it;
    it is stored in the step's detail (`mcpStatus`) only then.
  - The original goes to the server log only.
  - The redaction recognises secrets, not personal data, so an operator-facing message can
    still name a person. A resolved incident is deleted 90 days after it was resolved.
    **Follow-up:** run error messages and incident messages join the user purge
    ([ADR-0186](0186-user-purge-erases-one-person.md)) through a knowledge-graph method that
    names a person's name, e-mail and channel ids, so the purge can find them in free text.
    Until then the kernel's sentence in the run context, the ADR-0406 bound on every action
    message and the 90 days limit the risk. The acknowledging operator's `users.id`
    (`acknowledged_by`) joins the same follow-up.

### A throwing action takes the step's fallback

When an **action** step throws and the step has a `fallbackTransitionId`, the run goes on along
that transition, exactly as for an unmet postcondition:

- The step's result in the run context is
  `{ ok: false, error: { code, category, message } }`, so the error path can branch on
  `steps.<id>.error.category` without reading text. `message` is the kernel's fixed sentence
  for the code (above), not the service's or the plugin's text.
- The step row records the cause (and `fallbackTransitionId` in its detail) and the actor as
  failed, although the run continues, as `no_role_holder` already does.
- The executor converts the throw into this result and records the step with postcondition
  `unmet`; the engine is not changed (ADR-0131).
- Without a fallback the run ends `failed` with the typed cause.
- **A loop is bounded.** The executor counts the throws of each action step in the run
  (`ctx.stepFailures`, executor-owned like `stepAttempts`, stripped from every start payload).
  The third throw ends the run `failed` with the typed cause, even when the step has a
  fallback, so a fallback that leads back to the same action does not call a service that
  fails on sign-in up to the run's step budget.
- **Retrying is safe only for an idempotent action.** A fallback that calls the action again
  repeats a call whose outcome may be unknown (`action_outcome_unknown`): it may already have
  taken effect. Such a retry path belongs only behind an action that is idempotent; an error
  path for any other action reports instead of retrying.
- **This holds for existing workflows.** A published workflow whose action step has a fallback
  takes it from the release that carries this record. That is what the field has meant since
  ADR-0131; until now a throw simply never reached it. The changelog names the change.
- An error path that ends the run normally ends it `completed`. The incident below still
  records the failure.

### An unattended failure opens an incident on the workflow

`conductor_workflow_incidents` (Conductor migration `0017`) holds at most one **open**
incident per workflow: opened at, last failure, failure count, the last run, the trigger kind,
the cause (code and redacted message), the failed step and its action id, acknowledged at and
by, resolved at and by which run. No run context and no step results are stored in it.

An incident names **where** it failed, so the operator surface can mark the step and offer the
right remedy: `stepId` and `actionId` are stored (from the last step row that carries an
error), and `mcpServerId` is derived when read from an action id of the form
`mcp:<serverId>:<tool>`, never stored. For a failed scheduled start all three are `null`.

- **What opens or updates it.** A real run (not a dry run) of a library workflow (not an
  agent-generated one) that was not started by hand and ends with a cause: `failed`, or
  `completed` after a failed action took its fallback. The process went on, but the service
  still needs the operator. Also a scheduled start that fails before any run exists
  (`start_failed`, no run id).
- **What does not.** A manual run that fails: the operator who started it is looking at it. A
  dry run. A cancel. A missed cron slot
  ([ADR-0251](0251-conductor-cron-missed-slots-expire.md)) stays a log line.
- **Repeat failures** raise the count, replace the cause and clear the acknowledgement: a new
  failure after "seen" is highlighted again. The same run reported twice does not count twice
  (run-ended is at-least-once, ADR-0128).
- **What closes it.** The next clean completion of the workflow by a run that *started* after
  the last failure; a manual run counts, because that is how an operator checks a fix. A
  resolved incident stays as history; the next failure opens a new one.
- **Acknowledging** marks it as seen and leaves it open. It records the operator's `users.id`
  (the audit actor, not the session's display subject). It is an operator act and is audited
  (`conductor.incident_acknowledged`,
  [ADR-0100](0100-admin-audit-trail-one-actor-rule.md)).
- **Best effort.** The incident is written after the run's terminal row is committed. A crash
  in between loses one report; the run's own row still carries the cause, and the next failure
  opens the incident.
- **No push.** Nothing is sent to a person. A log line `[conductor] incident on workflow …` is
  written; the outgoing `run.failed` webhook is unchanged.

### API

- `GET /conductors` carries `incident` on every workflow (the open incident or `null`).
- `GET /conductors/incidents` lists all open incidents, newest failure first. `incidents` is a
  reserved workflow slug.
- `POST /conductors/:slug/incident/acknowledge`; 404 `conductor.incident_not_found` when there
  is none ([ADR-0038](0038-conductor-routes-check-id-shape-400-then-404.md)).
- An incident carries its `category` and `mcpServerId`, both derived when read, and `stepId`
  and `actionId`.
- Without Postgres there is no incident store; the list carries `incident: null`.

### Consequences

- 🟢 **Good:** An expired sign-in is "sign in again" in the workflow list, not `effect_threw`
  in a run nobody opens.
- 🟢 **Good:** A workflow's error path runs for the failures it was drawn for, and can tell
  them apart.
- 🟢 **Good:** One open incident per workflow survives restarts and stays until the workflow
  ran clean.
- 🔴 **Bad:** Behaviour change for existing workflows with a fallback on an action step: a
  run that used to end `failed` now continues along the fallback and may end `completed`.
  Consumers of the `run.failed` webhook see fewer failures; the incident is where they show.
- 🔴 **Bad:** One transition serves "postcondition unmet" and "the action threw"; an author
  who wants to treat them differently branches on `steps.<id>.error` behind it.
- 🔴 **Bad:** An incident is only seen by an operator who opens the UI. Telling someone is a
  later decision.
- 🔴 **Bad (accepted residual risk):** the incident write is best effort; one failure can go
  unrecorded when the process dies between the run's commit and the incident's.
- ⚪ **Neutral:** A plugin action written before `ConductorActionError` existed reports
  `action_plugin_error` for every failure until it throws `ConductorActionError`.
- ⚪ **Neutral:** The operator UI (badge in the list and on the canvas, counter in the
  navigation, acknowledge, a link to the connection for `auth`) is its own change in
  `idaria-admin`.

## Pros and Cons of the Options

### E1a — New codes and a derived category

- 🟢 The cause is in the closed vocabulary every reader already switches on.
- 🔴 The vocabulary grows by eight codes.

### E1b — `effect_threw` with a status in `detail`

- 🟢 No new codes.
- 🔴 Every reader would look into an untyped `detail`; plugin actions have no status to put
  there.

### E2a — The step's fallback

- 🟢 No schema change, no change in the designer or the builder; matches ADR-0131.
- 🔴 Changes what existing graphs do on a throw.

### E2b — `errorTransitionId`

- 🟢 Existing graphs behave as before; unmet and thrown are separate edges.
- 🔴 A new field through schema, validation, designer, builder and templates for a distinction
  the result already carries.

### E2c — Only report

- 🟢 Smallest change.
- 🔴 A workflow still cannot react to its own failures.

### E3a — A stored incident

- 🟢 Acknowledging, counting, start failures without a run, history.
- 🔴 A table and a hook after every run.

### E3b — Derive from the last run

- 🟢 No migration.
- 🔴 No acknowledgement, nothing for a start that produced no run, and a later manual dry run
  would hide the failure.

### E3c — Push to an operator

- 🟢 Reaches someone who is not looking.
- 🔴 Needs a notion of who the operator of a workflow is and a channel to them; neither
  exists. It can be built on the incident later.

## More Information

- [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md) (superseded
  in the one point above),
  [ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md),
  [ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md),
  [ADR-0206](0206-unattended-mcp-callers-get-typed-outcomes-and-start-no-interaction.md),
  [ADR-0205](0205-mcp-calls-are-resent-only-when-safe-and-failures-end-only-their-request.md),
  [ADR-0251](0251-conductor-cron-missed-slots-expire.md).
- Code: `actionRunError`, `runErrorCategory`, `startFailedError`
  (`middleware/src/conductor/runError.ts`), `McpActionError`
  (`mcpActionInvoker.ts`), `ActionUnavailableError` (`realStepEffects.ts`), the fallback branch
  in `runExecutor.ts`, `ConductorIncidentRecorder` (`incidentRecorder.ts`),
  `ConductorIncidentStore` (`incidentStore.ts`), migration
  `middleware/src/conductor/migrations/0017_workflow_incidents.sql`, the routes in
  `routes.ts`, `onStartFailed` in `scheduleWorker.ts`; `ConductorActionError` and
  `conductorActionErrorCode` in `middleware/packages/plugin-api/src/conductorActionError.ts`.
