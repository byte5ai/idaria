# 0423 — A plugin capability can be `conductor_only`: the kernel runs it as a workflow action step and through nothing else

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), on the plan "Pleo receipts follow-up", stage 2 (an agent is
  assigned a plugin whose workflow actions no agent may run)
- **Supersedes:** none. Refines
  [ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md) (which plugin
  tools are actions). Amends rule 1 of
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) ("the plugin's own tool always
  runs"): a plugin's own `conductor_only` tool does not run through `ctx.tools.invoke`, and the
  refusal stands ahead of that record's grant check. The `in_model_turn` refusal of
  [ADR-0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md)
  stays as it is.

## Context and Problem Statement

A capability plugin registers tools with the kernel (`ctx.tools.register`). A tool whose
manifest capability declares `deterministic_action: true` is also an action a Conductor step can
run. The registration is one handler, and the kernel reaches that handler from several places:

| Route | Where | What decides today |
|---|---|---|
| The model's tool loop of an agent that holds the plugin | `Orchestrator.dispatchTool` | the agent's grant (ADR-0393), `isAvailable` hides the tool from the list but not from dispatch |
| An internal helper of such a turn | `subAgentToolHydration.ts` | the helper's tool list |
| Another plugin's `ctx.tools.invoke` | `pluginContext.ts`, `toolInvokeGate.ts` | the acting agent's grant, a declared dependency, or an operator grant (ADR-0393, ADR-0407) |
| The deterministic canvas action path (`agentToolInvoker@1`) | `index.ts`, `pluginToolInvoker.ts` | the default agent's grant; any tool id, not only declared actions |
| The tool servers (public MCP, the loopback server of the CLI runtime) | `wirePublicMcp.ts`, `ToolDispatchService` | the binding's agent and its grants |
| The fast lane and the replay of a learned plan | `ctx.tools.invoke` of the fast-lane plugin, then `prefetchedOutput` in the tool loop | as `ctx.tools.invoke` |
| A data action of a trigger | `src/triggers/dataActions.ts`, `readToolsOf` in `index.ts` | the trigger's agent and its read tools |
| The Builder preview of a draft plugin | `previewChatService.ts` (`runDirectTool`, the preview model's tool list) | nothing: the draft's tools never enter the kernel registry |
| A Conductor action step | `realStepEffects.ts` → `invokeAction` | the tool declares `deterministic_action: true`; the id is looked up in one registry for all plugins |

The first user of operator processes, `integration-pleo`, ships six actions that read the whole
company's open card expenses into a register, decide who is overdue and send reminders and an
escalation as an agent. They are meant for one caller: the workflow an operator published. In
stage 2 the agent that talks to people gets the same plugin, because it also needs the plugin's
chat tool (attach a receipt). From that moment every route above that runs "for an agent that
holds the plugin" can reach the six actions.

What protects them today is in the plugin: `isAvailable: () => false` (advertisement only) and a
check of the tool-call context the handler receives. A plugin cannot establish its caller that
way: the canvas action path and `ctx.tools.invoke` hand over no context or one built for another
purpose, and a handler that infers "no context, so it must be the Conductor" is guessing. The
send itself is refused inside a model turn (`in_model_turn`, ADR-0420), which that record calls
a brake; reading the register is not a send and has no brake at all.

How does a plugin state that a tool is a workflow step and nothing else, and who enforces it?

## Decision Drivers

- The caller of a tool is a fact of the kernel. Nothing a plugin sets, passes or infers may
  decide it ([ADR-0409](0409-a-turns-identity-is-the-kernels.md)).
- One handler, many dispatchers: a rule that every dispatcher has to remember fails at the next
  dispatcher somebody adds.
- A plugin is one package with one register and one set of settings; an agent tool and the
  workflow actions of the same integration share them.
- No operator click may turn a workflow step into an agent tool by accident.
- Published plugins keep working without a change.

## Considered Options

- **A — A manifest property `conductor_only` on the capability; the kernel refuses every route
  except the action step, at each dispatcher and once more at the handler**
- **B — The plugin checks its caller** (today's state)
- **C — Two plugins**: one with the actions, assigned to no agent, one with the agent tools
- **D — The operator grants tools per agent**, one by one
- **E — A general list of dispatch surfaces per capability** (`dispatch: [conductor, model, …]`)

## Decision Outcome

Chosen option: **A**.

### The declaration

A capability in `manifest.yaml` may declare `conductor_only: true`:

```yaml
capabilities:
  - id: "pleo_receipts_send_reminders"
    deterministic_action: true
    conductor_only: true
```

- It is a manifest fact, read by the kernel before `activate()`. There is no registration
  option with the same meaning: the install step, the plugin's manifest panel and the Hub show
  it without running plugin code, and plugin code cannot switch it per call.
- The kernel stamps the flag on the registration when the plugin registers a tool of that id
  (`NativeToolRegistration.conductorOnly`), on both registration calls of the plugin context
  (`register` and `registerHandler`). A tool is never in the registry without the flag it
  declared, not for the moment between `activate()` and a later registry update either.
- The flag is read from the manifest of the plugin that registers, and from no other. An
  action step runs the tool of the plugin whose manifest declared that action id, and no
  other plugin's tool of the same name: a plugin that registers a name another plugin declares
  as its action does not receive that plugin's steps.
- It requires `deterministic_action: true` on the same capability; without it nothing could run
  the tool. It excludes `canvas_output: true`; a canvas surface is an answer to a person. A
  value that is not a boolean is not guessed. In all three cases the plugin's activation fails
  with a message that names the capability, where the operator sees it. (The loader's usual
  rule, drop what is malformed, would here drop a restriction, which is the unsafe direction.)
- Default: absent means `false`. Every published plugin behaves as before.

### What the kernel does with it

A `conductor_only` tool runs when, and only when, the Conductor's run executor dispatches it as
the action of a step. The kernel decides that from its own action scope
(`conductor/actionScope.ts`, an `AsyncLocalStorage` only the run executor writes), which gains
the action id of the step: `{ runId, stepId, actionId }`.

Two lines, both in the kernel:

1. **Each dispatcher refuses by the flag, before grants and before the handler.**

   | Route | Behaviour |
   |---|---|
   | Agent hydration | never in an agent's tool list, prompt documentation or grant summary, whichever plugin assignment the agent has; `isAvailable` is not consulted |
   | The model's tool loop | a call that names the tool is answered like a call to a tool that does not exist |
   | Internal helpers | never hydrated. `holdsNativeTool` answers `false`, and the Agent Builder refuses to save a helper grant that names such a tool |
   | Fast lane, replay of a learned plan | refused as `ctx.tools.invoke`; a plan that names the tool is not replayed |
   | Data action of a trigger | not among an agent's read tools; a trigger that names it is refused at save and at firing |
   | `ctx.tools.invoke` | `ToolInvokePermissionError` with code `conductor_only`, ahead of the grant check of ADR-0393; neither a declared dependency nor an operator grant (ADR-0407) covers it. This holds for the owning plugin too, and inside a running action step |
   | Deterministic canvas action path (`agentToolInvoker@1`) | answers `undefined`, as for an unknown id |
   | Builder preview | the preview reads the flag from the draft's manifest: such a tool is offered to no preview model and the direct tool run refuses it. In a preview it runs only as the stubbed action step of a previewed workflow |
   | Tool servers (public MCP, CLI loopback) | not listed; a call by name is an unknown tool |
   | Setup option resolvers that name a tool id, any other or future kernel caller | refused |

2. **The registry does not hand the plugin's handler out.** A flagged handler is called from
   one function next to the tool registry, the same place and the same rule as the scope check
   of [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
   (section 8). What a caller finds as `registration.handler` is that function. It calls the
   plugin's handler only when `currentConductorAction()` exists, its `actionId` is this tool's
   id and the registration belongs to the plugin that declared the action; otherwise it throws
   a `ConductorOnlyError` and the plugin's code does not run. A dispatcher that forgets line 1,
   or one added later, is therefore still refused, and the test that pins the callers for
   ADR-0424 pins them for this check too. A refusal at this line means a dispatcher is missing
   its check: it is logged as an error, every time.

What follows from the scope being the kernel's:

- An **agent step** of a workflow is a model turn, not an action. It runs outside the action
  scope and reaches no `conductor_only` tool.
- The scope is for one handler call. It ends when the step settles: returns, throws or runs
  into its timeout. Work the handler left running after that (a timer, a promise nobody
  awaited) carries no scope the gate accepts; it is nobody's, as ADR-0393 says of a turn.
- Every turn entry clears the action scope (`Orchestrator.chat` and `chatStream`, the CLI
  runtime, the fast lane). A turn the kernel starts from inside an action (a plugin that asks
  an agent something while its action runs) therefore runs without it.
- An action does not call another `conductor_only` action. Steps are chained in the graph,
  where the run view shows them
  ([ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md)).
- Every kernel path that runs an action goes through the run executor and leaves a run record.
  There is no "try this action" call beside a run.
- `mcp:<serverId>:<tool>` actions and `webhook.post` are not plugin tools and are not touched.

### What it does not promise

`conductor_only` says *who dispatches* the tool: the graph an operator published
(ADR-0125, operator trust class). It does not say that no person's text reaches the tool. A
step's input is rendered from the run context (`{{ctx.*}}`, `{{steps.*}}`), and a workflow may
be started by a channel message
([ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md)) or follow
an agent step. An action validates its input like any other tool and treats it as data. The
workflow builder (a model) may place such an action in a draft; a draft runs only once an
operator publishes and activates it.

It binds the kernel's dispatch, and only that. The handler is a function of the plugin, and a
job, a route or another tool of the same plugin can call the logic behind it directly, as
rule 1 of ADR-0393 already notes. That a plugin's agent tools do not reach into its workflow
actions is a rule for plugin code, checked in review (boilerplate checklist), like the rule of
[ADR-0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md)
on what a plugin does with bytes.

### Refusal, log, audit

- Code: `conductor_only`. `ToolInvokePermissionError` gains a `code` property for it. The class
  stays kernel-local as ADR-0393 left it (no export in `@idaria/plugin-api`); a plugin tells
  the refusal apart by `name` and `code`. A model, a canvas and a tool-server client see the
  answer for an unknown tool, so the surface is no oracle for which workflow steps an instance
  has.
- Each refusal writes one kernel log line: tool, owning plugin, route (`model_loop`,
  `helper`, `tools_invoke`, `fast_lane`, `trigger_data_action`, `canvas_action`, `tool_server`,
  `builder_preview`, `handler_gate`, `other`), the calling plugin or the turn's agent. No
  input. Lines of the same tool, route and caller are counted, not repeated, within an hour;
  a second caller gets its own line. `handler_gate` lines are never folded: each one is a
  kernel defect.
- A run of the tool is recorded where action steps already are: the run and its step
  (`conductor_runs`, `conductor_run_steps`), with the typed result of ADR-0417. This record adds
  no second trail.
- The install step and the manifest panel name such capabilities as "runs only as a workflow
  step"; the page of an agent's tools does not list them. Adding the flag in a new version
  narrows what the plugin can do and needs no update confirmation. **Removing** it widens the
  reach of a tool: the update confirmation shows it (reason `removes_conductor_only`) and names
  the agents that hold the plugin and would gain the tool. The confirmation is required on
  every path that changes the version of an installed plugin: upload, Hub update, the
  reconcile of a bundled version, and for a plugin that is installed but inactive or errored.
  Where no person confirms (an unattended reconcile), the new version is not activated until
  an operator did.

### Compatibility

- A kernel older than this record ignores the property, and the tool would be reachable as any
  other. A plugin that declares `conductor_only` therefore sets its minimum kernel in `compat`
  to the release that brings the check, and keeps its own refusal in the handler until that
  minimum is the only kernel in use. The plugin's check is then a second opinion, never the
  decision.
- `isAvailable: () => false` stays what it is, advertisement for the turn; it is not needed on
  a flagged tool.

### Inventory (2026-12-08)

Capabilities that declare `deterministic_action: true`, from a code search over all
repositories of the organisation (default branches) and the kernel's bundled packages:

| Plugin | Actions | After this record |
|---|---|---|
| `integration-pleo` 0.4.0 | `pleo_receipts_read_open_expenses`, `pleo_receipts_evaluate_deadlines`, `pleo_receipts_send_reminders`, `pleo_receipts_escalate`, `pleo_receipts_weekly_summary`, `pleo_receipts_mark_resolved` | all six declare `conductor_only: true`; the setup rule "assign the plugin to no agent" ends |
| `x-studio` 0.1.16 | `x_studio_generate_variants`, `x_studio_revise_variant`, `x_studio_update_draft_status`, `x_studio_load_page`, `x_studio_show_draft` | unchanged: canvas actions (`canvas_output: true`), run by the canvas action path for a person |
| every other published plugin, bundled packages | none | unchanged |

Kernel actions (`webhook.post`, `mcp:…`) are not capabilities of a plugin.

### Consequences

- 🟢 **Good:** an agent can hold a plugin for its chat tool without gaining the plugin's workflow
  steps. The company-wide register is read by published workflows only.
- 🟢 **Good:** the decision is the kernel's on every route, and the wrapper catches the
  dispatcher nobody thought of.
- 🟢 **Good:** no migration and no change for published plugins; one manifest line for the
  plugin that needs it.
- 🔴 **Bad:** two checks for one rule. Accepted: the first gives each route its proper answer,
  the second makes a forgotten route a refusal instead of a leak.
- 🔴 **Bad (accepted residual risk):** on an older kernel the property is silent. The `compat`
  minimum and the plugin's own refusal cover the time until the Hub can reject such a manifest.
- 🔴 **Bad (accepted residual risk):** a person's text can still reach an action's input through
  a workflow the operator built that way; see "What it does not promise".
- ⚪ **Neutral:** kernel work: the flag on the registration, the wrapper, the refusal in each
  dispatcher (Builder preview and trigger data actions included), `actionId` in the action
  scope and its end with the step, the cleared scope at every turn entry, the action bound to
  its declaring plugin, `code` on `ToolInvokePermissionError`, the manifest check, the
  caller-pinning test shared with ADR-0424. Operator UI: the label in the manifest
  panel and the update reason. Hub: reject a manifest that declares `conductor_only` with a
  `compat` range that admits an older kernel. Plugin: `integration-pleo` declares the flag.

## Pros and Cons of the Options

### A — Manifest property, enforced by the kernel twice

- 🟢 The kernel knows its own dispatchers and its own action scope; nothing is inferred.
- 🟢 Declarative: visible at install, checkable by the Hub, not switchable by code.
- 🔴 A new manifest property that older kernels ignore.

### B — The plugin checks its caller

- 🟢 No kernel change.
- 🔴 The handler sees only what the dispatcher passes. Two routes pass nothing; the handler
  cannot tell them from the Conductor.
- 🔴 Every plugin writes the check again, and a wrong check is invisible until it leaks.

### C — Two plugins

- 🟢 Uses only what exists: the action plugin is assigned to no agent.
- 🔴 The canvas action path and a declared dependency still reach the actions; "assigned to no
  agent" is a setup rule an operator can break with one click.
- 🔴 Two packages, two versions, two installs for one integration, and the register and the
  settings must be shared across a plugin boundary that
  [ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md) keeps closed.

### D — The operator grants tools per agent

- 🟢 Fine-grained, and an operator sees each tool.
- 🔴 It answers another question (which agent may use which of a plugin's tools) and leaves the
  dangerous default: a click grants a workflow step to an agent. The author knows the tool is
  never an agent tool; that is not the operator's decision to repeat per agent.
- 🔴 Does not cover `ctx.tools.invoke` without an agent, nor the canvas.
- ⚪ Not adopted here. Should per-tool grants come later for other reasons, they select among
  the tools an agent may get and can never include a `conductor_only` tool.

### E — A list of dispatch surfaces

- 🟢 One mechanism for this flag and for `modelDispatchOnly` (#2319).
- 🔴 Combinations nobody needs and nobody tests; each new surface asks every plugin for a
  decision. Two booleans cover the two cases that exist. A later record may fold them.

## More Information

- Code today: `middleware/src/conductor/actionScope.ts`, `realStepEffects.ts` (`runActionStep`),
  `src/platform/pluginToolInvoker.ts`, `deterministicActionRegistry.ts`,
  `src/platform/pluginContext.ts` (`tools.invoke`), `toolInvokeGate.ts`,
  `src/agents/subAgentToolHydration.ts`, `src/mcp/wirePublicMcp.ts`,
  `packages/harness-orchestrator/src/nativeToolRegistry.ts` (precedent: `modelDispatchOnly`).
- [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  puts its check in front of the handler "from one place only" and lists the callers; this
  record uses that place and that list, and adds the Builder preview to it.
- Code read for the routes: `src/triggers/dataActions.ts`, `src/plugins/builder/previewChatService.ts`,
  `src/plugins/setupOptionsResolver.ts`.
- Drift noticed while writing: the header comment of `deterministicActionRegistry.ts` says the
  canvas action path requires `deterministic_action` and a canvas authorisation; the invoker
  runs any tool id the default agent is granted.
- [ADR-0413](0413-a-system-module-brings-no-model-facing-tools.md): which plugins bring
  model-facing tools at all.
- Implementation follows in its own pull request, with K3 of the plan; security review before
  merge.
