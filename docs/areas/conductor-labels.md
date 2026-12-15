# Conductor — rules (a run's discretion label set)

<!-- Part 5 of the conductor spec; see conductor.md for the parts. -->

**Code:** `src/conductor/{runDiscretion,realStepEffects,runExecutor,runStore,eventRouter,ephemeralRunService,workflowCompletionRouter}.ts`,
`…/harness-agent-runtime/src/discretion/workflowStepTurn.ts`, `src/conductor/migrations/0021_run_discretion_labels.sql`

## How a run gets its labels

<a id="con-30"></a>**CON-30** — A run has exactly one discretion label set (the serialised `LabelSet`); it only grows, and
everything the run hands on carries the whole set. Nothing lowers it; no deterministic transformation and no exception
exist for a run. An agent step adds what its turn keeps (the turn's labels plus the kept labels its egress checks were
spared), written with the step result in one transaction; a turn handing back no labels adds an unreadable label; a failed
step writes an error code and adds nothing. A plugin-tool or MCP-tool action step adds the label a tool result gets in a
turn (`source` = the declaring plugin or `mcp:<serverId>`, `restricted` when the administrator declared the integration so).
It adds no `access_scope` label today, which holds only while scoped tools stay closed in workflow steps (CON-32); opening
them requires the action result to carry the tool's registered scope as an `access_scope` label first, and a guard test
fails while `scopedToolsInWorkflows` is wired without it. `webhook.post` and a human step's answer add nothing; a typed result's person fields
add no `classification` label. Start: a run started by a channel event starts with the chat's `context` label
(no chat id or a failed reader lookup gives an unreadable or unknown-reader label); a run started by an agent
(`trigger_kind = 'agent'`, discussions included) with the starting turn's kept labels (unreadable without turn state);
administrator-started discussions, `manual`, `cron`, non-channel event and inbound webhook runs start empty. A follow-up run
starts with the ending run's whole set when its trigger mapped at least one resolved `pass` value, else empty; inheritance
is transitive. A preview keeps its set in memory with the same rules, stores no run and performs no egress check.
*Source: ADR 0438 (items 1, 2, 4).*

## Egress checks of a run

<a id="con-31"></a>**CON-31** — An agent step's turn starts seeded with the run's whole set: every egress check inside it sees
the set, and what it stores keeps the labels; a labelled run's agent step does not run without the workflow-step scope
wired. The step's turn is not checked against people when it ends; its answer goes into the run and is checked where it
leaves. An agent step is an agent egress: before the turn starts, `checkFlow(runLabels, { kind: 'agent' })` with the step
agent's granted systems (grants must cover every `source` label, any `classification` label refuses; unreadable grants are
none, except that a failed MCP tool-grant read withholds only the MCP servers and keeps enabled plugins and base modules); refused, the agent does not run and the step fails `discretion_refused` and takes its fallback; an empty set passes.
This check runs in `CONDUCTOR_AGENT_EGRESS_MODE`, default `enforce`; `audit` is the opt-out that evaluates and records the
would-be refusal (marker `mode:audit_only`) and lets the step run; every other check of a run is enforced. An
action step whose effect is `write` or undeclared (MCP actions always) is an integration egress before the tool is invoked
(the declaring plugin or `mcp:<serverId>` as system, the administrator's declared readership); `read` and `none` actions are
checked only for `access_scope` labels; `webhook.post` counts as a write to an undeclared integration; a refusal is a typed
action error with fallback and incident. Guards and trigger filters may test any path; only a branch decision leaves.
*Source: ADR 0438 (item 3).*

<a id="con-32"></a>**CON-32** — Where a run's content leaves: `say` is a people egress against the run's whole set, readers
being the destination chat's at the post with their field rights and access scopes; refused (or a failing check),
nothing of the text is posted, the withheld line goes out only in a run a person's channel message started, the step
records `said: false` (reason `discretion`), and an incident opens for an unattended run of a library workflow. A human
step's prompt, open notice and reminder are a people egress with the resolved holders as readers (non-uuid holders are
unknown readers; no discretion wired withholds); refused, holders get the step without rendered run content, naming
workflow and step only, and the step still opens. An outbound webhook with `include_context` is an integration egress
(checked once per run against the undeclared system `webhook.subscription`); refused, the delivery goes in the default
projection without context. A follow-up run is no egress; the labels go along. Every refusal, and every allowed flow that
crosses a context, writes a `discretion_flow_audit` row (label ids, reasons, run id, step id; no content), the agent
egress of an agent step included. Scoped tools stay closed in workflow steps (`scopedToolsInWorkflows` is set by no caller); opening them
is a separate step.
*Source: ADR 0438 (items 3, 5, 7).*

## Storage

<a id="con-33"></a>**CON-33** — `conductor_runs` holds the run's set and `conductor_run_steps` the labels each step added,
in serialised form (conductor migration 0021); the run's set is written in the transaction that writes the step result,
and a step whose labels cannot be stored fails without its result (an oversized set is stored unreadable). A stored set
that cannot be parsed is a label nobody may read. Runs from before the migration have no label record (`NULL`, distinct
from an empty set; after the content retention sweep `NULL` also means content removed, told apart by
`content_removed_at`) and run by the earlier rules: no seeding, no checks, `pass` as before, scoped tools closed; a waiting
run resumes unchanged; nothing is labelled after the fact. The stored sets are person data reached by the user purge.
`discretion_flow_audit` names run and step (`run_id`, `step_id`). Accepted by the owner: labels are per run, not per
value; an action's output carries its system's label only; start payloads of unlabelled triggers, human answers and graph
texts carry none; one bit per guard and filter; runs without a record run unchecked until they end; subscription-CLI steps
and helper inner calls add an incomplete set; stored reader lists age; deliveries that passed stay for their retention
without labels.
*Source: ADR 0438 (item 6); ADR 0443.*

## Purge and fail-closed reads

<a id="con-72"></a>**CON-72** — The user purge (dependency `workflowLabels`) removes the user's id from the readers of every
stored run and step label set, turns the user's own context label `owner:<id>` into the unreadable label and removes the
id from refusals recorded on steps (`ConductorRunStore.removeLabelReader`); the preview reports `workflowLabelRowCount`,
the purge `workflowLabelRowsCleared`. A step write grows the stored set under a row lock, so a purge during a run is not
undone; the purge first stores the SHA-256 of the id in `conductor_label_reader_purges` (rows older than 30 days are
deleted by a later purge), and a running step filters what it adds against it. Accepted: a write already in flight at
that moment can slip past.
Tested by: `test/conductorRunLabels.pg.test.ts`, `test/memoryPurgeUserIdentities.test.ts`
*Source: ADR 0438; ADR 0186.*

<a id="con-73"></a>**CON-73** — Missing discretion inputs refuse: no grant lookup or a failing one means no granted systems,
no field-right source means no field rights. A stored set that does not parse, or holds more than 256 labels
(`MAX_PERSISTED_LABELS`), reads as unreadable. A human step whose labels may not reach its holders stores the fixed
`WITHHELD_AWAIT_MESSAGE` (no step id, no token, never rendered on read). `CONDUCTOR_AGENT_EGRESS_MODE` accepts only `audit`
or `enforce`; any other value stops the kernel at start.
Tested by: `test/conductorRunDiscretion.test.ts`, `test/conductorRunLabelsExecutor.test.ts`
*Source: ADR 0438.*
