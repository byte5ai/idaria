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

## Publish validation and the builder

<a id="con-58"></a>**CON-58** — `validatePublishGraph` (every path that stores a version) adds to `validate()`: the cron
checks ([CON-49](conductor-runs.md#con-49)), the `workflow` trigger checks ([CON-23](conductor-workflows.md#con-23),
[CON-25](conductor-workflows.md#con-25)), a static `webhook.post` URL that must be HTTP(S) and the declared required
inputs of a registered plugin or MCP action (`invalid_action_input`; a run-token URL is checked at dispatch), and refuses
a `user` principal that is an id of the administrator account table (`invalid_user_ref`; directory object ids may be uuids
too). Builder drafts validate with event ids only as known refs, so an unknown action stays a placeholder step.
*Source: ADR 0132; ADR 0125.*

<a id="con-59"></a>**CON-59** — The workflow builder (`POST /conductors/builder/turn`) prompts with the viewer's template
catalog as a digest (at most 30 templates: id, `en` name and use case, version, slots) and the known action ids and agent
slugs (at most 60, sanitised). It may answer `templateProposals` (`{ templateId, version, reason, prefill, personNames? }`;
the field is absent without proposals): unknown or invisible ids are dropped, duplicates keep the first, at most 3, `version`
taken from the catalog, `prefill` kept only for declared slots and refs that resolve against live known refs (`channels`
and `events` structurally: any non-empty string stays). It also answers `missingCapabilities` (at most 20). A failing catalog or template-ref read gives a turn
without templates; a failing workflow ref read is `500 conductor.builder_failed`. The chat proposes and prefills only; instantiating stays on the `resolve`/`instantiate` routes.
*Source: ADR 0132.*

## People directory

<a id="con-60"></a>**CON-60** — `GET /conductors/people?q=&channel=&limit=`: `q` trimmed, at least 2 characters (`400
conductor.invalid_input`); `limit` default 10, clamped 1–25; 60 requests a minute per signed-in administrator and process, counted before validation (`429
conductor.rate_limited`); without a provider `200 { people: [], partial: false, channelTypes }`. The registry keeps one
provider per channel type (first registrant, released on deactivation), unions and de-duplicates by (`channelType`,
`principalRef`), caps at 25, treats a provider silent for 4 s as `unavailable`/`source_error` and drops entries without a
canonical ref; `partial` says an absent name proves nothing. `principalRef` is the channel binding key (Teams e-mail or
UPN, Slack member id); `channelUserId` never leaves the server.
Tested by: `test/conductorPeopleRoute.test.ts`, `test/peopleDirectoryRegistry.test.ts`
*Source: ADR 0252.*

<a id="con-61"></a>**CON-61** — The builder searches names in a `human` step with `principal.kind: user`, and names the model
lists under a proposal's `people` (slot key → name), after the model turn, never in the prompt: per attempt (at most 2) at most 5 step names plus 5 proposal
names, 5 candidates each; the answer carries the kept attempt's suggestions; names over 120 characters skipped. Without a hit for the whole name it searches per part (at most 3
parts, 20 hits each; a one-word name by its first 3 letters) and keeps hits whose order-independent word similarity
(brackets and commas ignored) is at least 0.7: at most 3, nearest first, `similar: true`. Each query (text and limit) runs once per turn
(retry included; a 3-letter name with no whole-name hit is searched twice) and counts against the administrator's `/people` limit; a refused query counts as unanswered. Answers:
`personSuggestions` per step, `templatePersonSuggestions` (`templateId`, `slotKey`, `query`, `candidates`, `partial`),
`personQuestions` (`query`, `similar`, `text` in `body.locale` or the guessed language) for names with only similar hits or,
with a complete directory, none. Questions and directory data never enter `reply` or the model; the kernel never writes
`principal.ref` and leaves `prefill.people` empty: choosing is the administrator's click.
Tested by: `test/conductorBuilderPeopleSimilar.test.ts`, `test/conductorBuilder.test.ts`
*Source: ADR 0056; ADR 0252.*

## Bots, ephemeral runs, boot order

<a id="con-62"></a>**CON-62** — The default channel bot is read per call (`defaultChannelBotKeyFrom`): the channel plugin's
`AgentIdentityProvider.defaultChannelKey?()`, else `DefaultChannelKeyProvider.defaultChannelKey()`; a source that throws or
answers empty passes to the next, and only when all do is there no default bot (only provisioned bots route; the turn does not fail). The kernel holds no plugin id or env
var for it. Bot keys compare trimmed and lower-cased (`28:<appId>`).
Tested by: `test/conductorDefaultBot.test.ts`
*Source: ADR 0028; ADR 0127.*

<a id="con-63"></a>**CON-63** — `conductorEphemeralRuns` is deny-by-default and registered per caller: for a plugin,
`listOwnRuns`, `saveRunState` and `cancelOwnRun` require `agentId` = the caller's plugin id, a mismatch answering like an
unknown run (`[]`, `{ saved: false }`, `{ cancelled: false, reason: 'not_found' }`) and logged; the kernel gets the unbound
service; `createEphemeralRun` under another id throws `EphemeralInvalidInputError`, and `poke` of a run not among the
caller's own answers `{ poked: false }`. Ownership is scoped in SQL (`created_by_agent`
through runs → versions → workflows). `listOwnRuns` returns `{ runId, workflowId, workflowSlug, patternId, expiresAt,
payload, state }` of running or waiting, unexpired, unreaped, uncancelled runs, `payload` without the executor-owned keys.
`saveRunState` is one owner-guarded `INSERT … SELECT … ON CONFLICT` into `conductor_ephemeral_run_state` (`runId` a uuid;
`state` a plain object without U+0000, at most 16 KiB serialised, also a schema CHECK; else
`EphemeralInvalidInputError`). `cancelOwnRun` re-checks ownership and calls `cancelRun(runId, 'agent:<id>')` → `{
cancelled, reason?: 'not_found' | 'already_ended' }`, every outcome logged. The state is deleted in the statement that reaps
the workflow (writes hold `FOR SHARE OF w`), and `purgeReapedRunState` sweeps stragglers every reaper tick. List, save and cancel
cap `agentId` at 256 characters; caller text is stripped of control characters and capped before it is logged.
Tested by: `test/conductorEphemeralRunsCapability.test.ts`, `test/conductorEphemeralRunStateStore.test.ts`, `test/conductorEphemeralRunService.test.ts`
*Source: ADR 0129.*

<a id="con-64"></a>**CON-64** — Plugins activate (`toolPluginRuntime.activateAllInstalled()`) before the Conductor is wired;
`conductorEphemeralRuns`, `conductorDiscussions` and `conductorChannelBindings` are provided later. A plugin resolves them
lazily on first use, never only in `activate()`.
*Source: ADR 0129.*

## Conductor-only updates

<a id="con-65"></a>**CON-65** — `POST /api/v1/admin/runtime/installed/:id/confirm-update` `{ to_version }` confirms a version
that declares fewer `conductor_only` tools than `InstalledAgent.conductor_only_tools` records: `404 runtime.not_installed`,
`503 runtime.confirm_unavailable` without catalog, `409 runtime.nothing_to_confirm` when none was dropped, `409
runtime.version_mismatch` (naming the waiting version) when `to_version` differs. It records the new declaration, audits
`plugin.conductor_only_removed` (before, after, removed, version), leaves an `inactive` plugin inactive and otherwise
reactivates (`502 runtime.reactivate_failed` with the confirmation). The tool and the channel runtime run the check before
loading plugin code ([PLG-87](plugin-platform-io.md#plg-87)). Accepted: an entry without a record compares with nothing,
so a bundled version dropping the flag would start unconfirmed; no bundled manifest declares `conductor_only`.
Tested by: `test/conductorOnlyUpdateConfirmation.test.ts`
*Source: ADR 0423.*

<a id="con-66"></a>**CON-66** — Plugins get `deterministicActionRegistry` as a frozen read-only view (`has`, `list`); only the
kernel registers in it, so which plugin declared an action id is the kernel's fact.
*Source: ADR 0423.*
