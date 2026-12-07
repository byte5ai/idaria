# 0393 — A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or what its manifest declares

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5)
- **Supersedes:** none. Closes the follow-up [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md)
  left open ("`ctx.tools.invoke` lets a plugin call kernel tools without an agent grant").

## Context and Problem Statement

`ctx.tools.invoke(name, input)` runs a handler of the kernel-wide native-tool registry with
no model in the seat. It exists for deterministic replays: an agent's fast lane and the
canvas run a read query a turn already planned (ADR-0074). The registry holds every plugin's
tools and the kernel's own.

ADR-0366 made a kernel tool beyond the base modules a capability an agent holds only through
a `kernel:<capability>` grant, and ADR-0016 did the same for plugin tools. Both rules are
enforced where the model's tool loop, the subscription CLI and the public MCP surface
dispatch. `ctx.tools.invoke` asked no grant question at all. It refused two things: `memory`
without `permissions.memory` (#909) and tools marked `modelDispatchOnly` (#2319). The claim
"one grant model, an agent's reach is what its grants say" did not hold on this path (#2417).

A call through this accessor comes in two situations. It runs **for an agent**: inside that
agent's turn, or in the agent's fast lane just before the turn. Or it runs **for no agent**:
a job, a route, activation. Whose grant covers the call in each?

## Decision Drivers

- One grant model. A tool an agent may not call in its tool loop must not run for that agent
  through a plugin either.
- The kernel decides. A plugin's own check of "what the agent offers" is a second line, not
  the rule.
- Without an agent there is nobody whose grants could be asked. What a plugin does on its own
  account must be what the operator saw when installing it.
- The instance default agent stays base only on every path (ADR-0366).
- Published plugins keep working, or break in a way the operator can see and fix.
- No exception by plugin kind that outlives its reason.

## Considered Options

The rule itself:

- **A — The agent's grant when the call runs for an agent; the plugin's manifest when it
  runs for none**
- **B — Manifest only:** a plugin declares every tool or capability it invokes, the agent
  is not asked
- **C — Refuse every call that is not the plugin's own tool** and remove the accessor's
  reach into other plugins and the kernel
- **D — Leave the kernel out;** the calling plugin checks `ChatAgent.offeredToolNames()`

System modules that run an agent's tools outside its turn and state no agent (the published
canvas presentation helper):

- **T1 — Transition:** they keep that one path until a release that names the agent
- **T2 — Refuse at once;** a system module names its agent or is refused like any plugin
- **T3 — Keep the exception for good**

Who may name the agent a call runs for:

- **N1 — System modules only**, the plugins that already hold `agentEnvelope@1`
- **N2 — Also every plugin granted to that agent**
- **N3 — Nobody;** only the kernel states an agent

## Decision Outcome

Chosen: **A**, with **T2** (owner decision, 2026-12-07; T1 and T3 rejected) and **N1**.

`ctx.tools.invoke` runs a tool only when one of these covers it
(`middleware/src/platform/toolInvokeGrant.ts`):

1. **The plugin's own tool** always runs. The plugin could call its handler directly.
2. **The call runs for an agent: that agent's grant decides, and nothing else.** The kernel
   asks the agent's `Orchestrator.isToolGranted`, the same question the tool loop asks. The
   instance default therefore holds the base modules only, a facilitator keeps its stricter
   rule, and a tool scoped to another orchestrator is refused. A manifest declaration
   (points 4 and 5) does not widen this: inside an agent's envelope the plugin has the
   agent's reach, not its own. A call runs for an agent in three ways, the first that applies:
   - **A system module names the agent:** `ctx.tools.invoke(name, input, { agentId })`
     (`ToolInvokeOptions`, plugin-api 1.118.0), with the `agents.id` it holds from
     `AgentEnvelope.agentId`. The kernel serves the call only for an enabled agent of its
     registry; an unknown or disabled agent is a refusal, not a fallback to the base modules.
   - **Kernel code states the agent** it acts for (`actingAgent`, `@idaria/orchestrator`). The
     wrapper of the fast lane (`wrapChatAgentWithFastPath`) does so for the whole triage,
     because the triage runs before the agent's turn exists. `actingAgent` is not part of
     `@idaria/plugin-api`.
   - **The turn context names the agent.** An agent the kernel cannot resolve here (no
     registry, unknown slug) holds the base modules only (ADR-0366: no registry, base only).

   A named or stated agent wins over a turn the call happens to run inside (a consulted
   agent's fast lane inside the asker's turn).
3. **No agent, base module:** runs. A base module reaches nothing outside the instance and
   scopes itself (ADR-0366, ADR-0044).
4. **No agent, kernel capability:** runs only when the plugin's manifest lists the capability
   under `permissions.kernel_capabilities` (ids as in ADR-0366: `sandbox`, `publish`,
   `processMemory`, `routines`, `triggers`, `transcription`, `calendar`, `selfExtension`).
   The loader drops unknown ids with a warning; the list is part of the plugin's
   `permissions_summary`. A kernel tool that is self-gated, unclassified or scoped to one
   orchestrator has no declaration to stand on and is refused.
5. **No agent, another plugin's tool:** runs only when the caller lists the owning plugin in
   `depends_on` (directly or through its dependency chain). No plugin kind is exempt.
6. The earlier refusals stay in front of all of this: `memory` runs only in the caller's own
   scope (#909), a `modelDispatchOnly` tool never runs here (#2319).

A refusal is a `ToolInvokePermissionError` that names the calling plugin, the tool and the
rule. It never reaches the handler.

### Who may name an agent (N1)

Naming an agent lets a plugin use that agent's reach without a turn of that agent. Open to
every plugin, it would be a way to pick the agent with the grants one wants. So only a plugin
whose **installed manifest** says `kind: system-module` may name one. The kind is read from
the catalogue entry of the installed plugin when its context is built, never from the call;
a system module enters an instance only on the operator's explicit confirmation
(`install.system_module_confirmation_required`, `becomes_system_module` on update). It is
the same predicate that publishes `agentEnvelope@1` (spec 2042 §5.2,
`middleware/src/platform/agentEnvelopeService.ts`): a module
that may run whole turns in an agent's envelope gains nothing by running one tool the agent
holds. Any other plugin that passes `agentId` is refused on every call, its own tools
included, so the misuse is loud.

N2 (plugins granted to the agent) was rejected: a capability plugin granted to several
agents could choose among them from a job or a route, where no person addressed any of them.
Inside the agent's turn such a plugin already has the agent's reach (point 2). N3 was
rejected because the canvas helper runs in a plugin; the kernel has no frame around its calls
in which to state the agent.

### No transition for system modules (T2)

The canvas presentation helper (`ui-orchestrator` in `idaria-ui-support`, a system module)
runs the tools the turn's agent offers before and after that agent's turn: fast path, canvas
refresh, row details, deterministic actions. Its versions built before plugin-api 1.118.0
name no agent. The owner decided on 2026-12-07 that they are refused like any other plugin
(point 5) instead of keeping the old path for a transition: the canvas helper gets a release
that names its agent in the same change set, and an exception by kind would have left the
kernel out of exactly the path this record closes.

What an older version loses is the deterministic part: the canvas fast path, canvas refresh,
row details and native deterministic actions. A refused fast-path call is a miss and the
agent answers the turn (ADR-0074). The kernel writes one log line per plugin for the first
such refusal, naming plugin and tool and what to do; it cannot tell at activation whether a
plugin's code names its agent. A kernel older than 1.118.0 ignores the option, so the new
plugin version runs on both and can be installed before the kernel is updated.

### Paths this record does not bind

- **`agentToolInvoker@1`** (the kernel half of the canvas' deterministic actions) asks the
  instance default agent, not the agent the action runs for. Since ADR-0366 that agent holds
  the base modules only, so the service runs no plugin tool; it is not a second way around
  this rule. A system module runs such an action through `ctx.tools.invoke` with `agentId`.
  Retiring the service is a follow-up.
- **Conductor action steps** run a plugin tool that declares `deterministic_action` for a
  workflow an operator built. They are the operator's, not an agent's or a plugin's, and stay
  under the Conductor's own records.

### Consequences

- 🟢 **Good:** The grant model of ADR-0016 and ADR-0366 now holds on the last dispatch path,
  for every plugin kind. A plugin granted to an agent cannot give that agent a kernel
  capability or another plugin's tool the agent was not granted.
- 🟢 **Good:** The fast lane of every channel is checked by the kernel against the answering
  agent: the kernel wrapper states it, the canvas helper names it. The wrapper's own
  `offeredToolNames()` check (ADR-0074) stays as a second line.
- 🟢 **Good:** What a plugin does on its own account is declared: capabilities in
  `permissions.kernel_capabilities`, other plugins in `depends_on`.
- 🔴 **Bad:** `ui-orchestrator` versions built before plugin-api 1.118.0 lose the canvas fast
  path, refresh, row details and native deterministic actions on a kernel with this record
  until they are updated. `docs/upgrading.md` says so.
- 🔴 **Bad:** A capability plugin that called another plugin's tool or a kernel capability
  from a job or a route without declaring it is refused after the upgrade. No published
  plugin does (inventory of the sibling repositories, 2026-12-07).
- 🔴 **Bad:** Accepted residual risk: a system module chooses the agent it names. That is the
  trust `agentEnvelope@1` already places in it, and the reach is bounded by that agent's
  grants.
- ⚪ **Neutral:** `actingAgent` is a second ambient scope next to the turn context. It is
  entered in one place and read in one place.
- ⚪ **Neutral:** Follow-ups: the `ui-orchestrator` release that names its agent
  (`idaria-ui-support`); the install dialog in `idaria-admin` lists `kernel_capabilities` next
  to the other permissions. Until it does, that declaration is visible in the manifest and in
  the plugin's `permissions_summary` only.

## Pros and Cons of the Options

### A — Agent's grant with an agent, manifest without

- 🟢 Same question on every dispatch path; the base-only default and the facilitator rule come
  for free.
- 🟢 Agent-less work stays possible, and is declared.
- 🔴 Needs the kernel to know the agent: a second scope for the fast lane, and an option
  through which the canvas helper names it.

### B — Manifest only

- 🟢 Static, visible at install, no ambient state.
- 🔴 A declared plugin would reach its tools in the turn of an agent that holds none of them:
  the plugin becomes the wider envelope. That is the path this record closes.
- 🔴 The fast lanes cannot declare a set that depends on the agent.

### C — Own tools only

- 🟢 Smallest surface.
- 🔴 Removes the deterministic fast lane and the canvas refresh (ADR-0074), or moves them into
  the kernel, which is a larger change than the problem needs.

### D — The plugin checks

- 🟢 No kernel change.
- 🔴 The state before this record. A rule every caller has to remember is not a rule
  (ADR-0366, option C there).

### T1 — Transition for system modules

- 🟢 Nothing breaks on upgrade.
- 🔴 The kernel stays out of the canvas path for as long as the transition lasts, and an
  exception by plugin kind tends to stay. Rejected by the owner on 2026-12-07.

### T2 — Refuse at once

- 🟢 One rule for every plugin kind from the first release.
- 🔴 Older canvas helper versions lose their deterministic paths until updated.

### T3 — Keep the exception

- 🟢 No plugin change ever.
- 🔴 "One grant model" would not hold for system modules. Rejected by the owner on
  2026-12-07.

### N1 / N2 / N3 — who names an agent

- See "Who may name an agent" above: N1 reuses the trust of `agentEnvelope@1`; N2 lets a
  plugin choose among the agents that hold it; N3 leaves the canvas helper without a way.

## More Information

- Builds on [ADR-0016](0016-least-privilege-and-the-agent-envelope.md) (explicit plugin
  grants), [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md) (base
  modules, kernel capabilities as grants), [ADR-0290](0290-credential-broker-reaches-agents-only-as-a-granted-capability.md)
  (the credential broker stays `modelDispatchOnly`), [ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md)
  (no boundary, fail closed), [ADR-0074](0074-fast-lane-one-triage-deterministic-query-any-miss-falls-back.md)
  (a fast-lane miss falls back to the agent: a refusal here is such a miss).
- Issue #2417 names ADR-0365 as the record of the `kernel:<capability>` grants. That record is
  ADR-0366; ADR-0365 is the registry default.
- Code: `decideToolInvoke` (`middleware/src/platform/toolInvokeGrant.ts`), the `invoke`
  accessor in `middleware/src/platform/pluginContext.ts`, `ToolInvokeOptions`
  (`middleware/packages/plugin-api/src/pluginContext.ts`), `actingAgent`
  (`middleware/packages/harness-orchestrator/src/actingAgent.ts`), `extractKernelCapabilities`
  (`middleware/src/plugins/manifestLoader.ts`).
- A legacy package of the retired kind `extension` counts as a system module here, as it does
  for `agentEnvelope@1` (`effectiveKind`).
- Tests: `middleware/test/toolInvokeGrant.test.ts`,
  `pluginContextToolsInvokeGrants.test.ts`, `fastLaneActingAgent.test.ts`,
  `manifestKernelCapabilities.test.ts`.
