# Conductor — rules (origin rule, runs, ephemeral workflows, human steps, the engine, templates, schedules)

<!-- Part 2 of the conductor spec; see conductor.md for the parts. -->

**Code:** `packages/conductor-core/src/` (`engine`, `predicate`, `validate`, `template`, `textSlots`, `runTokens`),
`src/conductor/` (`realStepEffects`, `channelBotOwnership`, `runStore`, `runResumeWorker`, `runExecutor`, `runContext`,
`ephemeral*`, `awaitStore`, `groupMemberResolver`, `templateCatalog`, `templateRoutes`, `templateStore`, `scheduleWorker`,
`scheduleStore`), `src/scheduler/zonedCron.ts`
**Decisions:** [ADR-0131](../adr/0131-conductor-pure-engine-decides-the-kernel-performs.md) pure engine, kernel performs the steps,
[ADR-0463](../adr/0463-a-named-set-of-people-is-a-group-in-code.md) group and member in code

## The origin rule

<a id="con-10"></a>**CON-10** — Work started by a message to a bot runs as that bot's agent, or not at all.
`assertChannelOriginAllows` runs before every agent step: not channel-triggered → allowed; channel-triggered with no bot,
or an unknown or unattributable bot → refused; a known bot → the step's agent must be that bot's agent. A `workflow`
trigger started from a channel stays bound at every hop, and an undefined origin fails closed. The trigger is read once per
drive; a run that cannot be read back counts as not channel-triggered. Channel triggers are events (and webhook event ids)
with the `teams.` prefix. One owner resolution serves both directions (`channelBotOwnership.ts`): a provisioned identity
always wins; the only other owned bot is the configured default bot, resolved through the chat's binding, then the
registry; a provisioned bot whose agent is not active, and any other unknown bot, is refused; an agent speaks through its
own bot or the default bot only when it resolves to this agent. An agent step is a consultation
(`assertBlueprintAllows(agent, 'consultation')`), so a blueprint without it cannot run as a step. Action and human steps
are not bound by the origin rule. Accepted: a channel-triggered workflow cannot hand the request to a second agent; a
channel plugin omitting the bot id gets every agent step refused.
*Source: ADR 0127; ADR 0435.*

## Runs

<a id="con-11"></a>**CON-11** — A checkpoint per step: `recordStepAndAdvance` writes the step row, `current_step_id` and the
context in one transaction before the next step; a resume never repeats a recorded step. Every driver holds a random lease
token in `conductor_runs.claimed_by`; every step and park write is fenced on it (zero rows → `RunLeaseLostError`, the
driver stops); each step refreshes the heartbeat. Reconcile is the resume path: `ConductorRunResumeWorker` polls every 60 s
and claims `running` rows whose heartbeat is older than 15 minutes with `FOR UPDATE SKIP LOCKED`, at most 20; notifications
are an optimisation only. No path creates dry runs (so none is resumed). The step
timeout (10 minutes) stays strictly below the stale window (asserted by a test). Versions are immutable: a publish appends
a version and moves `active_version_id`; a run stays on its version. Cancellation sets `cancel_requested_at` atomically
only on a `running` or `waiting` run and never clears it; a waiting run ends at once, a running one at its next step
boundary; every park re-checks it; no mid-step kill. The executor-owned keys `steps`, `stepAttempts`, `stepFailures`,
`transcript`, `transcriptText` are stripped from every start and preview payload (top level only; `ctx.speaker` stays the
caller's). A run that does not complete records a redacted, truncated `ConductorRunError`, copied to the run row. The
run-ended notification is at-least-once, so webhook subscribers tolerate duplicates. Accepted: a step whose effect ran but
whose record did not commit runs again; no effect idempotency keys; a step timeout does not kill the turn; an orphaned run
waits up to 15 minutes and a poll; a running step cannot be cancelled.
*Source: ADR 0128; ADR 0438.*

## Ephemeral workflows

<a id="con-12"></a>**CON-12** — Agent-started workflows come only from curated patterns: `createEphemeralRun` instantiates
only a `TemplateManifest` shipped in `src/conductor/patterns/` (never user or plugin templates); the caller fills slots and
a context payload, the kernel owns the graph. Create and start are one call with origin `ephemeral` and a slug under the
reserved prefix `eph-` (manual create and template instantiate refuse it, `400 conductor.reserved_slug_prefix`); ephemeral
workflows never appear in the library. TTL defaults to 24 hours (`CONDUCTOR_EPHEMERAL_DEFAULT_TTL_MS`), clamped to 7 days
(`…_MAX_TTL_MS`); at most 3 active per agent and 10 creations per hour (env-tunable). A reaper every 60 s first requests
cancellation of an expired workflow's runs, then reaps logically (disabled, `reaped_at`) and deletes physically only rows no
run references. `listOwnRuns` and `saveRunState` let a creator read back its active runs with payload and a size-capped
state blob, filtered by owner in SQL; a write to a foreign, terminal or reaped run updates nothing.
`conductorEphemeralRuns` compares the supplied `agentId` with the caller's plugin id for owner-scoped methods (a mismatch
answers like an unknown run); `createEphemeralRun` and `poke` pass through, a create mismatch is logged. An ephemeral
attachment binds one chat to one such workflow and is released by the reap. Accepted: a run inside a step at
expiry ends only at the next boundary; a plugin can spend another agent's creation quota (only logged); a new kind of
generated process needs a kernel release.
*Source: ADR 0129.*

## Human steps

<a id="con-13"></a>**CON-13** — An await is a row (`conductor_awaits`) opened when the run parks and closed by one
conditional `UPDATE … WHERE status = 'waiting'`; response and deadline race on it. Principals are `user:<id>` (trimmed,
lower-cased) or `group:<key>` (trimmed); groups are late-bound, their members resolved at dispatch, every reminder and every
response through the `GroupMemberRegistry` (local source `conductor-local`, which external sources cannot shadow). A partial
lookup is never a conclusion: with a source unavailable `quorum: 'all'` does not complete and an empty list does not mean
nobody; the run waits for its deadline (inbox and reminders may use the shrunken list). Only a current holder may answer
(`AwaitResponderNotHolderError`), under any of their addresses. Quorum is `any` (default) or `all` (every current holder;
requires a deadline and a fallback). A step with no reachable holder takes its fallback or fails and records
`no_group_member`. A deadline-bearing step must declare an in-graph fallback (`deadline_without_fallback`); a timeout is
`await_timed_out`. Approval is fail-open by default (only explicit `{approved: false}` rejects) and strict with
`human.strictApproval` (only explicit `{approved: true}` approves); `approval_fail_open` warns when such a step gates an
action. A rejection never takes an unguarded transition (not the deadline fallback, not a terminal completion); without a
matching guard the run ends `failed` (`approval_rejected_no_transition`); `rejection_unguarded_edge` and
`timeout_equals_approval` warn. A timer step is an await without holder (`principal_kind = 'timer'`), parks for an ISO-8601
duration, then fires its fallback, and is not in the inbox. The await message is rendered once at open (a dash for an
unresolved token, length-capped). Accepted: the default stays fail-open; an unreachable holder source stalls `all` until
the deadline; graphs with an unguarded edge after a human step fail on rejection.
*Source: ADR 0130; ADR 0446.*

## The engine

<a id="con-14"></a>**CON-14** — `@idaria/conductor-core` is pure and I/O-free (types, JSON schema, `validate()`,
`evaluatePredicate()`, `nextStep()`); the kernel owns persistence and effects through `StepEffects`; no external engine,
no separate repository. A workflow is a data graph of `agent | action | human | timer` steps, transitions with optional
guards, `entryStepId` and triggers; every trigger kind funnels into `ConductorRunExecutor.startRun`. Guards and exit
postconditions are a predicate AST (`eq ne gt lt gte lte exists in matches and or not always never` over paths rooted at
`ctx` and `stepResult`), total (a missing path or type mismatch is `false`, also for `ne` against an unresolvable
`valuePath`). `nextStep()`: an unmet postcondition takes the step's fallback; else exactly one matching guard advances;
several are `stuck` (`ambiguous_guards`); none takes the fallback, else completes a terminal step, else `stuck`. `stuck`
ends the run `failed` with a typed cause, as does `MAX_STEPS = 1000` (`max_steps_exceeded`). Validation refuses
unreachable steps, a cycle of only unguarded transitions, a deadline or timer without fallback, `quorum: 'all'` without
deadline and fallback, and missing per-kind config; dangerous but legal shapes warn. `ctx.stepAttempts.<stepId>` is bumped
before each step. An effect may supply a default postcondition for a step without one; the step's own always wins. There
are no parallel branches, no sub-workflow call (a `workflow` trigger chains runs), no N-of-M quorum. Accepted: the
predicate language is small; `matches` compiles per evaluation (invalid is `false`, slowness unbounded); overlapping guards
fail only at run time.
*Source: ADR 0131.*

## Templates

<a id="con-15"></a>**CON-15** — A `TemplateManifest` is a complete `WorkflowGraph` plus metadata and slot declarations;
instantiation substitutes a mapping and hands an ordinary graph to validate and publish. Grammars: ref placeholders
`slot:<kind>:<key>` (singular kind: `agent`, `action`, `role`, `event`, `channel`, `person`) only in the six ref fields
(agent, action, human principal, human channel, `say` channel, trigger event), `person` only in `human.principal.ref` of a
`user` principal; `slot:text:<key>` only in `step.prompt` and `human.message`, from the mapping or a default; run tokens
`{{ctx.path}}` and `{{steps.<id>.<field>}}` survive and render per run (one grammar in `runTokens.ts`). Substitution walks
designated fields, never a string replace; ref values are trimmed. An unresolved run token is a visible dash in
`human.message` and empty in `prompt`, action `input` and `agentId`; a new interpolated field chooses its policy.
`checkTemplateManifest` requires metadata, a valid graph, unique slot keys, every placeholder declared and every slot used,
version an integer ≥ 1 (absent = 1); strict mode (plugin and hub imports) makes any concrete ref an error. `LocalizedText`
is a string or `{ en, de?, … }` with `en` required. One viewer-scoped catalog of bundled, plugin and user templates (bundled
> plugin > user on an id clash; a broken bundled file is skipped and logged; a CI test over the shipped catalog gates it).
User templates are versioned append-only with a review status; `shared`, `pending` and one's own are visible; edits are
author-only (`403 conductor.template_forbidden`). Every person slot must be mapped at instantiation (`400
conductor.template_slot_mapping_incomplete`); derivation gives each source principal a neutral key, suggests an unused
slug and returns action steps whose input holds an HTTP(S) URL. Review: author approval is `403
conductor.template_self_approval_forbidden` when another active administrator exists (a single administrator may self-approve,
recorded as `selfReview`); submit, approve and reject compare status and version atomically and are audited; a stale
reviewed version is `409` (without `reviewedVersion` the version observed in the request is reviewed); a new version
returns to `private`. Telemetry of instantiation is anonymous and append-only; a workflow keeps its template id and version
for an "update available" hint. Accepted: several placeholder syntaxes; pinned install-local refs do not travel; an
unavailable second administrator delays sharing.
*Source: ADR 0132; ADR 0252; ADR 0253.*

## Schedules

<a id="con-16"></a>**CON-16** — The schedule poller evaluates a plain five-field expression against wall time in the row's
IANA zone (`cronMatchesInZone`); the database claims absolute minutes; a skipped civil minute cannot match, a repeated one
can match at each absolute minute; an unknown zone is logged and the schedule skipped. Reconciling keeps the row and its
cursors and takes the zone the cron trigger declares (a new row without one starts in UTC, a kept row without one keeps
its zone); an instance time-zone change moves no schedule. The run records the zone at dispatch. Only the current absolute minute can
start a cron run; missed slots are not caught up; a durable inspection cursor per schedule makes the next poll after a gap
log the matching slots of the last 24 hours and any older uninspected window; an on-time slot of a disabled workflow or
schedule is logged once by the poll winner. `POST /conductors/emit` lists matching disabled event subscribers under
`suppressed`. Accepted: a minute claimed by a process that exits before starting the run is not retried.
*Source: ADR 0250; ADR 0251; ADR 0240.*

## Groups in code

<a id="con-40"></a>**CON-40** — A named set of people is a group, its people are members. Store and
routes: `ConductorGroupStore`, `/api/v1/admin/conductors/groups`, `/groups/:key`,
`/groups/:key/members` (`memberId`), answers `{ groups }`, `{ group }`, `{ members }`, codes
`conductor.group_*`; registries `GroupSourceRegistry` and `GroupMemberRegistry`; run error
`no_group_member`, diagnostic `group_has_no_members`; graph `human.principal.kind: 'group'`, slot kind
`groups`, placeholder `slot:group:<key>`, `unknown_group_ref`. `holder` stays for an await's responders
(`resolveAwaitHolders`, `not_a_holder`, `holder_unreachable`). Conductor migration `0023_groups.sql`
renames `conductor_roles` to `conductor_groups` and `conductor_role_assignments` to
`conductor_group_members` (`group_key`, `member_id`) with trigger and function, and rewrites
`conductor_awaits.principal_kind`, the stored run error code, the graphs of versions and drafts and the
template manifests. The old spelling is refused by name: a graph with a human principal of kind `role`
or a `slot:role:` placeholder fails with `retired_principal_kind`, a template with `slots.roles` with
`template_retired_slot_kind`, also for templates a plugin ships. Audit rows written before keep
`conductor.role_*` and `conductor-role:<key>`; new rows use `conductor.group_*` and
`conductor-group:<key>`. Run-step `actor` blobs, `error_message` texts and ephemeral run state are not
rewritten. Accepted: no rollback past the migration.
*Source: ADR 0463.*

<a id="con-41"></a>**CON-41** — `groups` is a reserved workflow slug (`/conductors/groups` would shadow
`/conductors/:slug`); `roles` is free again. `0023_groups.sql` never stops on such a workflow: a removed
one (`reaped_at` set) is left alone; a live one whose slug is `groups` in any case gets the first free
of `groups-workflow`, `groups-workflow-2`, …, and `triggers[].sourceWorkflows` of published versions and
drafts follow. Each rename raises `NOTICE conductor.reserved_slug_renamed: …` with the workflow id and
both slugs; the Conductor migrator writes notices of the form `conductor.<code>: …` to the boot log
(`[conductor] migration <file>: …`) and no others. Accepted: addresses outside the kernel that carry
the old slug stop working; `conductor_template_instantiations.workflow_slug` keeps the slug the
workflow was created under.
*Source: ADR 0463.*

<a id="con-49"></a>**CON-49** — A cron trigger may name `timezone`: an IANA name containing `/`, or `UTC` (no offsets or
abbreviations), stored in canonical form. `validate()` refuses an unknown zone or a `timezone` on a non-cron trigger
(`invalid_cron_timezone`; on a `workflow` trigger `invalid_workflow_trigger`) and one expression with two zones
(`conflicting_cron_timezone`); publish also runs `checkCronSchedule` ([AGT-37](agent-model.md#agt-37)) per cron trigger,
refused as `invalid_cron` naming trigger and code. Schedule rows are per trimmed expression and reconciled in the publish
transaction (a removed expression's row is deleted). `GET /conductors/:slug` returns `schedules` (`{ cron, timezone }[]`).
*Source: ADR 0250; ADR 0240.*

## Group administration

<a id="con-50"></a>**CON-50** — `POST /conductors/groups` `{ key, label, description? }` → 201 (`409 conductor.group_exists`);
`PATCH /groups/:key` `{ label }` → `{ group }`; `DELETE /groups/:key` → 204, `409 conductor.group_in_use` while it has
members or a published workflow references it; an unknown key is `404 conductor.group_not_found`, a missing field `400
conductor.invalid_input`. `POST /groups/:key/members` `{ memberId, action: 'add'|'remove' }` → `{ members }`. Any
administrator may add any member, themselves included; the control is the audit: `conductor.group_created`,
`conductor.group_updated`, `conductor.group_deleted` (target `conductor-group:<key>`, the stored group), and
`conductor.group_members_change` per member move with actor, action, member and the resulting member set (best effort: a
failed write is logged, the move stands). `targetedSend` resolves `group:<key>` through the same `GroupMemberRegistry` as
approvals, so delivery to a group is attempted for each resolved member (no receipt guarantee): a partial member list
delivers to the known members only (`group_resolution_partial`), no provider for the channel delivers to nobody
(`no_targeted_send_provider`), and a provider may report a member unreachable. Accepted: no second person for a member move.
Tested by: `test/groupChangeAudit775.test.ts`, `test/groupChangeAudit775.pg.test.ts`
*Source: ADR 0130; ADR 0100.*

## Template routes

<a id="con-51"></a>**CON-51** — Template routes sit under `/api/v1/admin/conductors`, before `/:slug`. `GET /templates` →
`{ templates }`: the viewer's catalog ([CON-15](#con-15)), each manifest plus `source` (`bundled|user|plugin`), `status?`,
`createdBy?`, `version`, `latestVersion`, `instantiationCount`, `updatedAt?`; no catalog wired is `[]`. `GET
/templates/:id` and `/versions` are `404 conductor.template_not_found` for an invisible id. `POST /templates` `{ manifest
}` creates a `private` template owned by the viewer (`201 { template }`; `409 conductor.template_id_exists` on a clash with
any source; `400 conductor.template_invalid` with `errors`). `PUT /templates/:id` appends version `latestVersion + 1`
(`manifest.id` must equal `:id`, else 400) and `DELETE` (204) are author-only on user templates (`403
conductor.template_forbidden` for another author or a read-only source); without a store `503
conductor.templates_unavailable`. `resolve` and `instantiate` take an optional `version` (default latest, unknown 404).
`instantiate` `{ slug, name?, description?, mapping, enable? }`: no slug `400 conductor.invalid_input`; a taken or deleted
slug `409 conductor.slug_exists`, decided by the insert (`expectNew`); `enable` defaults to `false` (the workflow is
`disabled`); `name`/`description` default to the manifest's `en`; schedule reconcile and the `{ templateId, version }`
provenance commit with the publish; the telemetry row is best effort. The workflow is a copy; provenance only feeds the
update hint.
*Source: ADR 0132; ADR 0253.*

<a id="con-52"></a>**CON-52** — `POST /templates/:id/submit` (author only) moves `private` → `pending`, from any other
status `409 conductor.template_status_conflict`; `approve`/`reject` act on `pending`; each writes `admin_audit`
`conductor.template_submitted|approved|rejected` (target `template:<id>`, status, version; approve/reject add
`selfReview`); a reject by a
non-author answers `template: null` (private again). `POST /:slug/save-as-template` returns `{ draft, sourceWorkflow: {
slug, version }, urlInputStepIds }` built from the active version, every concrete ref a declared slot, nothing stored
(`404 conductor.workflow_not_found` without a published version). `GET /conductors` and `GET /:slug` add `template?: { id,
version, latestVersion, updateAvailable }` for a workflow with provenance, read from the viewer's catalog; an invisible
template reads `latestVersion = version`, `updateAvailable: false`.
*Source: ADR 0132; ADR 0253.*

<a id="con-53"></a>**CON-53** — A plugin declares templates in `permissions.templates` (package-relative paths).
`loadPluginTemplates` accepts only `.json` files that resolve inside the package root with `realpath` on both sides, parse,
carry an id `plugin:<pluginId>:<name>` unique in the plugin, pass `checkTemplateManifest({ strict: true })`, and whose
cron triggers pass `isValidCron`; nothing is executed. Any violation refuses the install (`install.template_invalid`).
Accepted templates register as read-only source `plugin` and leave on uninstall; the boot re-registration logs and skips
a failing template. Writes to such a template answer `403 conductor.template_forbidden`; instantiation validates live refs.
Tested by: `test/pluginTemplates.test.ts`
*Source: ADR 0132.*

## Run tokens, responses, timers

<a id="con-54"></a>**CON-54** — Run tokens are `{{ctx.<path>}}` and `{{steps.<id>.<field>}}` with segments
`[A-Za-z0-9_-]+`, one grammar (`runTokens.ts`) for authoring and runtime: a templated `step.agentId` is exempt from
`unknown_agent_ref`. Substitution is textual (a token never yields another JSON type) and never touches object keys; `:`
is no path character, so `slot:text:` tokens stay disjoint. `human.message` is rendered when the await opens (at most
`AWAIT_MESSAGE_MAX_CHARS` 4,000, ellipsis); a stored message still containing `{{` (an old row, or a context value that
itself holds a token) is rendered again on read against the run's context.
*Source: ADR 0132.*

<a id="con-55"></a>**CON-55** — A human step may declare `human.responseSchema` (JSON Schema 2020-12). `resolveAwait`
checks every response after the holder gate and before recording it; a mismatch records nothing, keeps the await open and
throws `AwaitResponseInvalidError` (`422 conductor.response_invalid` with `problems`: JSON pointer and rule, at most 5
named, never values); the card resolver (`conductorAwaitResolver@2`) passes it on. A schema that does not compile is
refused at publish (`human_response_schema_invalid`) and refuses every response if it reaches a run. A non-holder answer
is `403 conductor.await_forbidden`. `previewRun` normalises human answers as `resolveAwait` does (absent =
`{ approved: true }`, strict approval applied). Accepted: a `resolveAwait` losing its lease to a concurrent cancel answers
500 while the run ends `cancelled`.
*Source: ADR 0130.*

<a id="con-56"></a>**CON-56** — An agent step's last fenced `json` block, up to 16 KiB, becomes `stepResult.data`
(unparsable or larger: none). `conductorEphemeralRuns.poke(runId)` expires a run's open timer await at once. Timer awaits
never appear in `GET /conductors/awaits/pending` (waiting human awaits with `resolvedHolders` and `unreachable`); only the
deadline poll and `poke` expire them; a run cancel closes a still waiting one `cancelled`.
*Source: ADR 0130; ADR 0129.*

<a id="con-57"></a>**CON-57** — The bundled patterns (`src/conductor/patterns/`, today `discussion`) shape output by audience
(`WHO READS THIS:`), not by numeric word or item caps; Teams markdown rules, section structure (the discussion closing keeps at most three
sections of 1–4 bullets), fenced-JSON verdict
contracts and transcript-is-data guards stay hard (`test/conductorPatternPromptAudience.test.ts`).
*Source: ADR 0129.*
