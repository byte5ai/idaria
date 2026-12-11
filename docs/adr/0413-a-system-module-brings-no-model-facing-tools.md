# 0413 — A system module brings no model-facing tools; a capability plugin ships them and is granted per agent

## Status

Accepted — vocabulary superseded by [ADR-0454](0454-system-function-replaces-system-module-as-the-product-term.md) (product term "system function" for "system module"; the decision stays)

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5)
- **Supersedes:** —

## Context and Problem Statement

A tool reaches an agent with a grant set only when its owning plugin is granted to that agent
(`Orchestrator.isToolGranted`, [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md)).
Only capability plugins (kinds `integration`, `tool`, `skill`) can be granted; the admin API
refuses any other kind with `not_a_capability_plugin` (#2054).

The canvas presentation helper `@idaria/ui-orchestrator` (repo `byte5ai/idaria-ui-support`) is a
system module and registers three model-facing tools: `canvas_publish_rows`,
`canvas_publish_choice` and `canvas_publish_lumen`. No named agent can be granted them, and the
instance default agent holds the base modules only. So, apart from grant rows written before
#2054, no agent is offered the tools: canvas
views stay unfilled, no refresh recipes are recorded, and the canvas fast path and refresh have
nothing to replay (issue #2510, seen during the live check of `idaria-ui-support#10`).

[ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) settled how a system module *calls*
tools: inside the grant of the agent it works for. It did not say whether a system module may
*own* tools the model calls. Is the gap intended, and how does the canvas reach an agent?

## Decision Drivers

- One grant model: what a model may call is reach, and reach is a grant an operator gave
  ([ADR-0016](0016-least-privilege-and-the-agent-envelope.md), ADR-0366).
- The base set of ADR-0366 is a fixed list; widening it widens every agent, the instance
  default included.
- A missing grant must show, not look like an empty canvas (spec 2042 INV-7).
- Published versions of the canvas helper must keep activating on a new kernel.
- The three tool names are a contract for other code: the Privacy Shield's producer list, the
  fast path's learning capture and refresh recipes, the helper's canvas-output allow-set.

## Considered Options

- **A — Tools of an installed system module are part of every standard agent's envelope**
- **B — The model-facing tools move to a capability plugin that operators grant per agent**
- **C — Keep as is and document**

## Decision Outcome

Chosen option: **B** (owner decision on issue #2510), because it keeps one grant model and
leaves the base set of ADR-0366 as it is.

1. **The rule.** A system module brings no model-facing tools. It is infrastructure of the
   turns it runs in and acts there as a caller (ADR-0393). When infrastructure needs a
   model-facing surface, a capability plugin ships that surface and is granted per agent. The
   system module keeps the state and offers the work as a service the capability plugin
   requires. This record binds system modules. It does not decide whether channel or model
   plugins may own model-facing tools (no core plugin of those kinds registers one); archetype
   plugins keep their own rule (the facilitator's engine grant, [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md)).
2. **Canvas.** A new plugin `@idaria/canvas-publish` (kind `tool`, repo
   `byte5ai/idaria-ui-support`) registers the three tools with unchanged names and specs. Its
   handlers forward to the service `canvasPublish@1`, provided by `@idaria/ui-orchestrator`
   from 0.7.0 on. The helper keeps the handlers, the per-turn privacy dataset resolution and
   the provenance stash. `@idaria/canvas-publish` declares `requires: canvasPublish@^1`, so it
   activates only next to a helper that no longer registers the tools itself. The two never
   register the same name; the native tool registry throws on a duplicate.
3. **Deterministic canvas actions follow the same rule.** An action on `canvas_publish_lumen`
   runs through `ctx.tools.invoke` for the turn's agent (ADR-0393, point 3). The tool is no
   longer the helper's own, so the call needs that agent's grant of `@idaria/canvas-publish`,
   like the model path.
4. **A missing grant is visible, without a new contract.** The envelope's agent already says
   which tools its model is offered right now: `ChatAgent.offeredToolNames()` of the
   `agentEnvelope@1` facade ([ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)).
   A tool is in that set only when it is registered, its plugin is ready and the agent holds the
   plugin; the instance default agent (ADR-0366) never has `canvas_publish_rows` in it. The
   helper asks it before it composes a new view. When the set holds no canvas-output tool
   (neither `canvas_publish_rows` nor a tool another plugin declares with `canvas_output`),
   no skeleton is composed: the turn runs as a plain chat answer and the canvas says that the
   agent needs `@idaria/canvas-publish` installed and granted. Paths that need no model-facing
   canvas tool keep working without it: deterministic actions of other plugins, refresh from
   a recorded recipe, and in-place turns on a view that already exists. When the member is
   absent, the helper behaves as before. A dedicated `holdsPlugin` on the envelope was considered and dropped: it
   answers only the grant, so a granted plugin that failed to activate would still leave an
   empty canvas, and it would have needed a plugin-api release before the plugin could ship.
5. **The kernel names the registration; it does not refuse it.** Published
   `@idaria/ui-orchestrator` up to 0.6.x registers its tools during activation and calls
   `canvas_publish_lumen` as its own tool through `ctx.tools.invoke`. A refusal of
   `ctx.tools.register` would fail that activation and break the canvas outright. So the kernel
   logs the registration once per plugin and tool
   (`middleware/src/platform/systemModuleTools.ts`); the kind is read from the installed
   plugin's catalogue entry, never from the call. A refusal can follow with the next plugin-api
   major. No core system module registers a model-facing tool today. The bundled memory
   providers use `registerHandler` for the kernel's `memory` tool; that stays, because the
   kernel owns that tool's spec and scoping (ADR-0366).
6. **The instance default agent stays base only** (ADR-0366). A canvas that should fill views
   is bound to a named agent that holds `@idaria/canvas-publish`.
7. **No migration writes grants.** `@idaria/canvas-publish` is not installed on existing
   instances; the install flow offers a capability plugin to the agents the operator picks.
   Agents with legacy grant rows for `@idaria/ui-orchestrator` (from before #2054) lose the
   tools when the helper is updated to 0.7.0 and need the new grant.

### Consequences

- 🟢 **Good:** One grant model for the canvas too; the reach view lists canvas publishing per
  agent.
- 🟢 **Good:** The base set of ADR-0366 does not grow; no agent gains reach by an update.
- 🟢 **Good:** The drift of #2510 shows in the log (kernel) and in the canvas (helper) instead of
  as views that stay empty.
- 🔴 **Bad:** Operators install and grant one more plugin before a canvas fills views.
- 🔴 **Bad:** Updating the helper to 0.7.0 without installing `@idaria/canvas-publish` leaves
  canvas views unfilled. It is shown as a hint, not silent, but it is a step an operator can
  miss.
- 🔴 **Bad:** Two packages to version together (`canvasPublish@1` is their contract).
- ⚪ **Neutral:** Any plugin that requires `canvasPublish@1` can, inside a turn, have the real
  rows of a `datasetId` resolved into a canvas sentinel, as it can through `privacyRedact@1`
  today. If `privacyRedact` is ever restricted to fewer callers, `canvasPublish@1` needs the
  same restriction.
- 🔴 **Bad (accepted):** The rule is a log line, not a refusal, until the next plugin-api major.
  A system module can still register a tool that reaches no agent with a grant set.
- ⚪ **Neutral:** A granted agent is offered the canvas tools only in canvas turns: the plugin
  marks them available per turn, so other channels do not carry their specs.
- ⚪ **Neutral:** Tool names and specs are unchanged; the Privacy Shield's producer list, the
  fast path's learning capture and refresh recipes
  ([ADR-0074](0074-fast-lane-one-triage-deterministic-query-any-miss-falls-back.md)) need no
  change.
- ⚪ **Neutral:** Follow-ups outside this repo: `@idaria/ui-orchestrator` 0.7.0 and
  `@idaria/canvas-publish` in `byte5ai/idaria-ui-support`.

## Pros and Cons of the Options

### A — System-module tools in every standard agent's envelope

- 🟢 The canvas works for every agent without an operator step.
- 🔴 Extends the base set of ADR-0366 by whatever an installed system module registers; the
  list stops being fixed and stops being the kernel's.
- 🔴 Widens every agent's reach, the instance default included, with tools no operator granted
  and the reach view does not list.

### B — A capability plugin ships the tools, granted per agent

- 🟢 Same rows, same reach view, same audit trail, same refusal as every other tool.
- 🟢 The system module keeps its state; only the model-facing surface moves.
- 🔴 One more plugin to install and grant; two packages to release together.

### C — Keep and document

- 🟢 No change.
- 🔴 The canvas stays broken for every agent with a grant set, which since ADR-0366 is every
  agent an operator configures.

## More Information

- Issue byte5ai/idaria#2510; follow-up of #2417 / #2483 (ADR-0393).
- Builds on [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md) (base
  set, grants), [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) (a system module
  as a caller, `agentId`), [ADR-0016](0016-least-privilege-and-the-agent-envelope.md)
  (envelope), [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (`agentEnvelope@1` is handed out as a facade with `offeredToolNames`).
- Terms: system module, capability plugin, instance default agent in `docs/terminology.md`.
- Code: `middleware/src/platform/systemModuleTools.ts` (notice, called from `tools.register` in
  `middleware/src/platform/pluginContext.ts`), `chatAgentFacade` with `offeredToolNames`
  (`middleware/src/channels/pluginServiceFacades.ts`), `Orchestrator.offeredToolNames`
  (`middleware/packages/harness-orchestrator/src/orchestrator.ts`).
  Tests: `middleware/test/systemModuleTools.test.ts`,
  `middleware/test/pluginContextToolsInvokeGrants.test.ts`.
