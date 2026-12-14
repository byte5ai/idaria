# Conductor — rules (administrator processes, action scope, access scopes in runs, value slots, other holdings)

<!-- Part 6 of the conductor spec; see conductor.md for the parts. -->

**Code:** `src/conductor/{realStepEffects,actionScope,routes,builderAgent,awaitWorker}.ts`, `…/harness-agent-runtime/src/conductorActionScope.ts`,
`src/consultation/consultationStore.ts`, `packages/conductor-core/src/templateValueSlots.ts`

## Administrator processes

<a id="con-34"></a>**CON-34** — Conductor triggers (`manual`, `cron`, `event`, `webhook`, `workflow`) are for administrator-authored
processes; an agent's own proactivity uses the agent triggers (`on_event`, `wake_at`, `wake_every`), never a Conductor
trigger. A Conductor action step that runs a plugin tool declaring `deterministic_action` runs it for a workflow an
administrator built: the run is the administrator's, the agent and plugin grant rules (an agent grant, the `ctx.tools.invoke` gate)
do not apply, and it stays under the Conductor's records. Every kernel path that runs an action goes through the run
executor and leaves a run record; there is no "try this action" call beside a run; the workflow builder may place a
`conductor_only` action in a draft, which runs only once an administrator publishes and activates it. A discussion counts only
explicit consultation grants in both directions of every pair; a team assignment (lead → member) never counts there.
*Source: ADR 0020; ADR 0393; ADR 0423; ADR 0018; ADR 0387.*

## The action scope

<a id="con-35"></a>**CON-35** — Only the boot handle opens a Conductor action scope: `conductorActionScope.ts` exports the
readers and the clearing (`currentConductorAction`, `outsideConductorAction`, `outsideConductorActionGenerator`);
`installConductorActionScope()` returns the one opener (`open`, `run`) and a second call throws; `src/index.ts` takes it
at module load, before uploaded plugins load, and passes it through `wireConductor` to the run executor; an earlier install
by other code fails the boot. The workflow-step turn scope opens the same way (`installWorkflowStepTurns()` returns the one
opener; the package exports only its readers). No handle, no scope: an executor without it runs actions without a scope, so
a `conductor_only` action is refused and kernel services an action calls read no run and no step.
*Source: ADR 0442 (rules 8, 9).*

## Access scopes in runs

<a id="con-36"></a>**CON-36** — A run a person's channel message set off is, for its agent steps, action steps and data
actions, for the readers of that chat: the run carries `ctx.chatId`, the readers are enumerated again at
every call however long the run waited, a scoped tool runs only when every reader holds the scope, and a run without the
reference or whose chat can no longer be enumerated in full is refused (readers are read for Teams only). A run no
person's message set off (schedule, webhook, administrator start, `workflow` follow-up) is unattended kind `workflow`: its
originator is the account that published the running version (`published_by`), a scoped tool runs only while that
originator holds the scope now, asked at every call; the originator answers for one destination only, a recipient written
into the workflow's definition, and every other way out is checked as an egress; a plugin cannot declare a run unattended
or name its originator. Both apply only once scoped tools are opened in workflows ([CON-32](conductor-labels.md#con-32)).
Accepted: a workflow whose originator was not recorded (a version saved without `published_by`, every ephemeral run)
cannot use a scoped tool.
*Source: ADR 0424 (points 8, 9).*

## Template value slots

<a id="con-37"></a>**CON-37** — A template may declare value slots in `slots.values` and name one in its graph with
`slot:value:<key>` (key `[A-Za-z0-9_-]+`), a fourth grammar disjoint from the others: recognised only in designated fields
and only as the whole value, never combined with a run token; instantiation replaces the field with the mapped value in its
own JSON type. Types: `duration` (ISO-8601, optional `min`/`max`; in `step.timer.duration`, `step.human.reminderInterval`,
`step.human.deadline` or a string in `step.input`), `schedule` (`{ cron, timezone }`, IANA zone required; in `trigger.cron`,
writing `cron` and `timezone`), `number` (optional `min`/`max`/`integer`; in `step.input`), `choice` (one of 2–12 declared
options; in `step.input`), `person` (one directory person `directory:<id>`, or an array with `multiple`; in `step.input`).
The mapping is validated before the graph is built (`missing`, `wrong_type`, `invalid_duration`, `out_of_range`,
`not_an_integer`, `invalid_cron`, `invalid_timezone`, `unknown_option`, `unknown_person`, `inactive_person`); a failed value
is a missing slot and nothing is instantiated. `duration`, `schedule`, `number` and `choice` may carry a default (never
reported missing; a schedule default may omit the zone, the administrator's mapping always states one); a `person` slot has no
default and the builder leaves it unfilled; an `optional` person slot may stay empty. `slot:person:` stays a human step's
recipient; a `person` value slot is an action input. `checkTemplateManifest` treats value slots like the others. Until the
implementation lands only the declaration types exist, and `checkTemplateManifest` refuses a manifest that declares
`slots.values` or names a `slot:value:` token anywhere in its graph (`template_value_slots_unsupported`). Without Postgres or a directory source a `person` value slot cannot be mapped.
*Source: ADR 0416.*

## Other holdings

<a id="con-38"></a>**CON-38** — The step kinds are `agent | action | human | timer` (the `dev_job` port was removed, not
generalised). When the workflow builder's agent answers with a privacy refusal, the builder throws
`ConductorBuilderUnavailableError` instead of parsing it as a graph (`503 conductor.builder_unavailable`, also for a
missing registry or builder agent). An agent step states its live-turn origin: `discussion` for a run carrying the
discussion authorization, else `workflow`, with `ref` = the workflow id. Human steps keep their own reach (people the
kernel holds a chat reference for, group members) and never send through `adminDirectSend@1`; no step kind
messages a directory person (such sends are a plugin action calling the service under its grant); a delivered direct send
creates no Conductor state, and the person's reply is an ordinary turn of that agent's bot.
*Source: ADR 0063; ADR 0196; ADR 0376; ADR 0420.*
