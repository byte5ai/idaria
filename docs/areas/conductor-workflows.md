# Conductor — rules (open notices, workflow-to-workflow triggers, run content retention)

<!-- Part 4 of the conductor spec; see conductor.md for the parts. -->

**Code:** `src/conductor/{awaitWorker,awaitStore,workflowCompletionRouter,workflowTriggerLedger,workflowTriggerMarks,workflowTriggerPublish,runContentRetention}.ts`,
`packages/conductor-core/src/workflowTrigger.ts`

## Open notices of human steps

<a id="con-22"></a>**CON-22** — A human step notifies its holders when it opens. The await worker sends it, not the executor:
every tick (one minute), before reminders, it lists waiting human awaits with `notified_at IS NULL` whose deadline has not
passed, claims each with a conditional `UPDATE … SET notified_at = now WHERE notified_at IS NULL AND status = 'waiting'`
(an await that already sent a reminder is never claimed), and only the winner delivers; at most one open notice per await.
Delivery is the reminder path (holders resolved live and de-duplicated, `quorum: 'all'` dropping those who answered,
`ApprovalReminder` card, `unreachable` flag) with the step message without the `Reminder:` prefix; when the run's labels
refuse the holders, the notice carries no rendered run content and names workflow and step only. While the step's channel
has no proactive sender the notice stays owed for at most 15 minutes after the await opened; after that it is spent and the
await flagged `unreachable`; with no current holder it is spent, flagged and logged. The first reminder is due one
`reminderInterval` after the open notice. `human.notifyOnOpen: false` (in the graph schema) writes the await already
notified; absent or `true` notifies. Timer awaits are written as notified. Conductor migration 0019 marked every existing
await notified in the block that added the column. A preview sends nothing. Accepted by the owner: the notice is at most
once (a crash after the claim, a throwing send or a failed holder lookup spends it); every human step of an existing
workflow now messages on open (inbox-only workflows set `notifyOnOpen: false`); a holder without a channel binding is
flagged at once.
*Source: ADR 0422; ADR 0438.*

## Workflow-to-workflow triggers

<a id="con-23"></a>**CON-23** — A `workflow` trigger names 1 to 10 exact `sourceWorkflows` slugs (no pattern, no `eph-`
prefix, not its own slug; each must exist at publish, `unknown_workflow_ref`); `outcomes` is a non-empty subset of
`completed`, `failed` (default `["completed"]`; `cancelled` is no value); `filter` is an optional predicate evaluated
against `{ ctx: <the ending run's final context>, stepResult: <sourceRun> }` (absent = always; unresolvable = false).
`sourceWorkflows`, `outcomes` and `pass` are valid only on `kind: 'workflow'`, and `eventId`, `cron`, `timezone` are
refused on it (`invalid_workflow_trigger`). The follow-up's initial context is exactly `{ sourceRun: { runId,
workflowSlug, outcome, errorCode, errorCategory, endedAt }, input? }` (error fields only for `failed`; never the message;
`input` only with resolved `pass` values), sanitized like any start payload. A run reaching `completed` or `failed` is
evaluated against the active version of every enabled library workflow whose trigger names its slug, as an internal source
(never an event id); previews and ephemeral runs start nothing. A `cancelled` run is not evaluated, and `failed` does not
touch the source's incident.
*Source: ADR 0435.*

<a id="con-24"></a>**CON-24** — Exactly once per ending run and target: the start transaction takes a transaction-scoped
advisory lock on (source run, target) and starts nothing if a run of the target already names the source run; a unique
partial index on (`sourceRunId`, `targetWorkflowId`) is the second line. The router claims the source run
(`follow_ups_claimed_at`) before evaluating and marks it (`follow_ups_evaluated_at`) after every target; a second call gets
no claim; a target that fails unexpectedly leaves the run unmarked. A reconciliation pass in every process, once a minute
(first tick one interval after boot), evaluates runs that ended `completed`/`failed` in the last 24 hours, not marked,
unclaimed or claimed more than 5 minutes ago, and leaves a run alone for 30 seconds after its end; it reads the target as it
is then and starts only missing targets. Runs that ended before conductor migration 0020 count as evaluated. Nothing else
is caught up: a target found disabled, without an active version or unpublished, enabling a workflow, or an expired cron
slot starts nothing later. Accepted: exactly once only within 24 hours; a re-evaluation can report a bound hit twice and can
start a target enabled after the source ended; marks are per source run, so after one unexpected failure every target is
evaluated again.
*Source: ADR 0435.*

<a id="con-25"></a>**CON-25** — Bounds: publish refuses a cycle in the directed graph of `workflow` triggers over all active
versions plus the graph being published (`workflow_trigger_cycle`, naming the slugs); a self-reference is refused as
`invalid_workflow_trigger`. Known deviation: see [#2886](https://github.com/byte5ai/idaria/issues/2886). At run time a target already in `triggerSource.chain`, or
the ending run's own workflow, is not started (`trigger_cycle`). Depth: `triggerSource.depth` is 1 for the first
follow-up and a run at depth 3 starts none (`trigger_chain_too_deep`); a longer chain at publish warns
`workflow_trigger_chain_long`. Rate: at most 60 starts per rolling 60 minutes per (source, target), counted from stored
runs (`trigger_rate_limited`). When a bound hits, nothing starts, the reason is logged and an incident opens on the target
(category `workflow`; no message to people, no admin audit). A filter not matching, an outcome not listed or a disabled
target is a log line only (the disabled case as suppressed `workflow_disabled`); a target without an active version is not
listed at all. Known deviation: see [#2887](https://github.com/byte5ai/idaria/issues/2887). Accepted: the publish check sees active versions only and two
concurrent publishes can close a cycle (the run-time check stops it); the rate bound is per pair.
*Source: ADR 0435.*

<a id="con-26"></a>**CON-26** — A follow-up is an unattended run with trigger kind `workflow` and inherits nothing: it runs the
active version of its own workflow, its agent steps as their configured agents, human steps resolve their own principals,
action steps run in the administrator trust class; the first run's starter, responders and chat are not part of it,
and `sourceRun` names no person. A workflow decides what may start it (the trigger sits in the target). `triggerSource` =
`{ sourceRunId, sourceWorkflowId, sourceWorkflowSlug, outcome, triggerId, depth, chain, origin, targetWorkflowId }`,
written by the kernel only. Sticky channel origin: when the ending run was started by a channel event or carries an
`origin`, the follow-up's origin is `{ eventId, addressedAgent }`, resolved once at the first hop and copied down the chain;
such a follow-up starts only when no agent step runs as another agent (skipped and logged otherwise, not an incident), and
not at all with agent steps when the addressed agent cannot be resolved; `assertChannelOriginAllows` reads it as the second
line (an unreadable record fails closed). A chain begun by `manual`, `cron`, a non-channel event or a webhook has no
origin. Follow-ups emit the outbound webhooks with `triggerKind: "workflow"`.
*Source: ADR 0435; ADR 0028; ADR 0127.*

<a id="con-27"></a>**CON-27** — `pass` maps at most 10 keys (identifiers, never `__proto__`) to dot-paths into the ending
run's context; a value must be a string of at most 1,000 characters, a number, a boolean or `null`; a path resolving to
anything else or nothing leaves its key out, logged; nothing is truncated. `transcript` and `transcriptText` are always
refused (publish `invalid_workflow_trigger`; at run time left out and logged). A path into an agent step's result is
allowed for a source run with a label record (the follow-up inherits its labels, [CON-30](conductor-labels.md#con-30)); for
a source run without one it is refused at run time against the version that run ran on. A mapped value must carry no
personal data (the administrator's contract; the kernel checks shape and size); person fields of typed results are not in the
context and cannot be mapped. `filter` may test any path, agent output included; it reads, it does not copy. Known
deviation: see [#2891](https://github.com/byte5ai/idaria/issues/2891). Accepted: a filter leaks one bit per ending run; a `pass` value is as clean as the
administrator's mapping (reached only by retention and the user purge); the kernel does not check action output that echoes
agent output.
*Source: ADR 0435; ADR 0438 (item 4).*

<a id="con-28"></a>**CON-28** — A graph stored as a new version may not declare `kind: 'channel'` or `kind: 'agent'` triggers
(`unsupported_trigger_kind` with the trigger id and the kind to use instead); every path that stores a version runs
`validatePublishGraph` (`POST /conductors`, template instantiation, the builder; the builder's `set_trigger` refuses both and
its prompt offers `workflow` next to `manual`, `event`, `cron`). Stored graphs stay: the schema keeps both kinds as
deprecated, so a stored version is read, shown and run (its trigger never fires) until a new version is published. The run
trigger kind is separate (`manual`, `cron`, `event`, `webhook`, `agent`, `workflow`; `channel` stays readable and is never
written; `agent` is still written for ephemeral runs).
*Source: ADR 0435.*

## Run content retention

<a id="con-29"></a>**CON-29** — A finished run's content leaves after its workflow's retention period. Only an ended run
(`completed`, `failed`, `cancelled`) is swept, at `ended_at + graph.retention.personalDataDays` of its own version (1–365,
default 90). What goes: `conductor_runs.context` → `{}`, its `error_message` and `discretion_labels` → `NULL`;
`conductor_run_steps.result`, `error_message`, `error_detail`, `discretion_labels` → `NULL`; `conductor_awaits.message` →
empty; `conductor_await_responses.response` → JSON `null`. What stays: run id, version, status, trigger kind, times, error
code, cancel requester and time, `trigger_source` (ids only), the step list (step id, `seq`, actor, outcome, transition,
times, error codes), await status, principal and times, a response's responder and time. The person-field retention of
[CON-19](conductor-results.md#con-19) still runs first. `conductor_runs.content_removed_at` marks a swept run (exposed as
`contentRemovedAt`); a reader that must tell a swept run from one before the label record checks it. Eager pass at start,
then every 6 hours, in bounded batches, one transaction per batch, idempotent; a failed tick is logged and retried. A run
whose follow-ups are not yet evaluated is skipped until they are, or until it ended more than 2 days ago. Not covered:
webhook deliveries (their own retention), ephemeral run state, incidents, the discretion flow audit; the user purge still
removes one person earlier. No new setting: `personalDataDays` governs run content too (raise it, max 365, to keep old
contexts). Accepted by the owner: an unresolved incident keeps its redacted message while open; old runs' context and
answers can no longer be inspected.
*Source: ADR 0443.*
