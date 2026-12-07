# 0393 — A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or a declared dependency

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
dispatch. `ctx.tools.invoke` asked no grant question. It refused two things: `memory`
without `permissions.memory` (#909) and tools marked `modelDispatchOnly` (#2319). The claim
"one grant model, an agent's reach is what its grants say" did not hold on this path (#2417).

A call through this accessor comes in two situations. It runs **for an agent**: inside that
agent's turn, or in the agent's fast lane just before the turn. Or it runs **for no agent**:
a job, a route, activation. Whose grant covers the call in each, and how does the kernel
know which agent it is?

## Decision Drivers

- One grant model. A tool an agent may not call in its tool loop must not run for that agent
  through a plugin either.
- The kernel decides, on facts the kernel established. A plugin's own check of "what the
  agent offers" is a second line, not the rule; a field a plugin can set is not a fact.
- Without an agent there is nobody whose grants could be asked. What a plugin does on its own
  account must be something an operator agreed to.
- The instance default agent stays base only on every path (ADR-0366).
- No exception by plugin kind that outlives its reason.

## Considered Options

The rule itself:

- **A — The agent's grant when the call runs for an agent; a declared dependency when it
  runs for none**
- **B — Manifest only:** a plugin declares every tool or capability it invokes, the agent
  is not asked
- **C — Refuse every call that is not the plugin's own tool**
- **D — Leave the kernel out;** the calling plugin checks `ChatAgent.offeredToolNames()`

Kernel capabilities with no agent (`execute`, `book_meeting`, … from a job or a route):

- **K1 — Allowed when the manifest lists the capability** (the direction issue #2417 gave)
- **K2 — Refused, with no way to open it**
- **K3 — Refused until an operator confirmed the manifest's declaration**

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

Chosen: **A**, with **K3** (owner decision, 2026-12-07; this record lands the refusal, the
operator grant follows in ADR-0407), **T2** (owner decision, 2026-12-07; T1 and T3 rejected)
and **N1**.

`ctx.tools.invoke` runs a tool only when one of these covers it
(`middleware/src/platform/toolInvokeGrant.ts`, asked by `toolInvokeGate.ts`):

1. **The plugin's own tool** always runs. The plugin could call its handler directly.
2. **A kernel tool bound to one agent's own instances never runs here**, whoever asks:
   `ask_user_choice`, `suggest_follow_ups`, `get_chat_participants`, `find_free_slots`,
   `book_meeting`, `query_knowledge_graph` (`KERNEL_NATIVE_TOOL_NAMES`). Their registry
   handler serves the instances of the most recently built agent, not of the agent the call
   runs for, so a grant check on one agent would run the tool on another's state. They belong
   to an agent's own tool loop.
3. **The call runs for an agent: that agent's grant decides, and nothing else.** The kernel
   asks the agent's `Orchestrator.isToolGranted`, the same question the tool loop asks. The
   instance default therefore holds the base modules only, a facilitator keeps its stricter
   rule, and a tool scoped to another orchestrator is refused. What the calling plugin's
   manifest declares does not widen this: inside an agent's envelope the plugin has the
   agent's reach, not its own. A call runs for an agent in three ways, the first that applies:
   - **A system module names the agent:** `ctx.tools.invoke(name, input, { agentId })`
     (`ToolInvokeOptions`, plugin-api 1.118.0), with the `agents.id` it holds from
     `AgentEnvelope.agentId`. The kernel serves the call only for an enabled agent of its
     registry; an unknown or disabled agent is a refusal.
   - **Kernel code states the agent** it acts for (`actingAgent`, `@idaria/orchestrator`). The
     wrapper of the fast lane (`wrapChatAgentWithFastPath`) does so for the triage, which
     runs before the agent's turn exists. What it states is the agent's grant check itself,
     and the statement ends when the triage returns. An agent turn that starts inside it is
     that turn's agent's.
   - **The call runs in a turn of the agent, and the calling plugin is part of that agent's
     envelope:** the agent holds the plugin (`Orchestrator.holdsPlugin`), or the caller is a
     system module. A plugin that merely has code in the turn (a turn hook of a plugin the
     agent was not granted) acts on its own account (points 4 and 5). The kernel opens the
     agent turn where a turn starts, `Orchestrator.chat` / `chatStream` and the
     subscription-CLI backend (`openAgentTurn`), and ends it with the turn. A turn that
     starts inside another agent's turn (a consultation) is its own agent's.
4. **No agent, kernel tool:** refused, base modules included. The way to open it for a
   plugin is an operator grant (see "No kernel tool without an agent").
5. **No agent, another plugin's tool:** runs only when the caller lists the owning plugin in
   `depends_on` (directly or through its dependency chain). No plugin kind is exempt.
6. The earlier refusals stay in front of all of this: `memory` runs only in the caller's own
   scope (#909), a `modelDispatchOnly` tool never runs here (#2319).

A refusal is a `ToolInvokePermissionError` that names the calling plugin, the tool and the
rule. It never reaches the handler.

### The facts the decision rests on are the kernel's

A rule is only as good as its inputs, so the kernel keeps them where a plugin cannot write:

- **Whose turn it is.** The kernel records the agent turn in a store of its own
  (`openAgentTurn` / `currentAgentTurn` in `turnContext.ts`), not in the turn scope. That
  scope (`TurnContextValue`, the `turnContext` service) is handed to plugins: a plugin can
  open one with any `agentSlug` in it and write onto a live one. Neither changes whose turn
  the kernel says it is, and the `agentSlug` field is not read for this decision. The agent
  turn ends with the turn; work a turn left running is nobody's afterwards.
- **Which agents exist and what they hold.** `orchestratorRegistry` answers for a named agent.
  Only a bundled module may resolve, replace or publish that service name
  (`BUNDLED_ONLY_SERVICE_NAMES`, `pluginServiceGrants.ts`), also while the name is still free.
- **The handlers themselves.** `nativeToolRegistry`, the raw registry, is bundled-only under
  its service name for the same reason: it runs any handler and asks nothing.

A package is "bundled" when the kernel found it in the package store of its own image
(`builtInPackageStore`, asserted in the catalogue wiring of `middleware/src/index.ts` and
nowhere else). The manifest cannot claim it, and an uploaded package that takes the id of a
bundled one reads as installed (#789, #794).

This record covers `ctx.tools.invoke` and these two service names. Reviewing the other
services the kernel publishes against the same rule (what objects they hand to a plugin) is
work in progress and lands separately.

### Who may name an agent (N1)

Naming an agent lets a plugin use that agent's reach without a turn of that agent. Open to
every plugin, it would be a way to pick the agent with the grants one wants. So only a plugin
whose **installed manifest** says `kind: system-module` may name one. The kind is read from
the catalogue entry of the installed plugin when its context is built, never from the call;
a system module enters an instance only on the operator's explicit confirmation
(`install.system_module_confirmation_required`, `becomes_system_module` on update). It is
the predicate that publishes `agentEnvelope@1` (spec 2042 §5.2,
`middleware/src/platform/agentEnvelopeService.ts`): a module that may run whole turns in an
agent's envelope gains nothing by running one tool the agent holds. Any other plugin that
passes `agentId` is refused on every call, before any tool is looked at, so the misuse is
loud.

N2 (plugins granted to the agent) was rejected: a capability plugin granted to several
agents could choose among them from a job or a route, where no person addressed any of them.
Inside the agent's turn such a plugin already has the agent's reach (point 3). N3 was
rejected because the canvas helper runs in a plugin; the kernel has no frame around its calls
in which to state the agent.

### No kernel tool without an agent

With no agent no kernel tool runs. The way for a plugin that needs one (the sandbox from a
job, say) is `permissions.kernel_capabilities` in its manifest **with the operator's explicit
confirmation**, stored as an operator grant; an update that declares a further capability
needs a new confirmation (owner decision, 2026-12-07). That path follows in its own record
(ADR-0407). Until then there is no exception.

Issue #2417 proposed the manifest declaration alone. A manifest line is the plugin author's
own statement: no operator grants it, an update can add it without a confirmation, and the
install dialog does not show it. That is not consent, which is why the confirmation is part
of the decision. `permissions.sql` works the same way (ADR-0050).

Base modules are refused too. ADR-0366 calls them harmless for an agent, in a turn; with no
agent none of them has a use, and two of them would act on some other agent's pending state
(point 2). The kernel tools of point 2 stay out even with a grant.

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
agent answers the turn (ADR-0074). The kernel writes one log line per activation of such a
plugin for its first refusal, naming plugin and tool and what to do; it cannot tell at
activation whether a plugin's code names its agent. A kernel older than 1.118.0 ignores the
option, so the new plugin version runs on both and can be installed before the kernel is
updated.

### Paths this record does not bind

- **`agentToolInvoker@1`** (the kernel half of the canvas' deterministic actions) asks the
  instance default agent, not the agent the action runs for. Since ADR-0366 that agent holds
  the base modules only, so the service runs no plugin tool; it is not a second way around
  this rule. A system module runs such an action through `ctx.tools.invoke` with `agentId`.
  Retiring the service is a follow-up.
- **Conductor action steps** run a plugin tool that declares `deterministic_action` for a
  workflow an operator built. They are the operator's, not an agent's or a plugin's, and stay
  under the Conductor's own records.
- **Code that goes around the plugin API.** Plugins run in the kernel's process. A plugin that
  imports kernel packages by path or reaches into process globals is outside what any
  accessor can enforce; the plugin boundary is the contract of `ctx` and the published
  services, and this record binds that contract.

### Consequences

- 🟢 **Good:** The grant model of ADR-0016 and ADR-0366 holds on `ctx.tools.invoke`, for
  every plugin kind. A plugin granted to an agent cannot give that agent a kernel capability
  or another plugin's tool the agent was not granted.
- 🟢 **Good:** The fast lane of every channel is checked by the kernel against the answering
  agent: the kernel wrapper states it, the canvas helper names it. The wrapper's own
  `offeredToolNames()` check (ADR-0074) stays as a second line.
- 🟢 **Good:** "Whose turn is this" has one answer, kept by the kernel outside the scope it
  hands to plugins.
- 🔴 **Bad:** `ui-orchestrator` versions built before plugin-api 1.118.0 lose the canvas fast
  path, refresh, row details and native deterministic actions on a kernel with this record
  until they are updated. `docs/upgrading.md` says so.
- 🔴 **Bad:** A plugin that is not bundled no longer resolves `nativeToolRegistry` or
  `orchestratorRegistry`, whatever its manifest declares. No plugin of the sibling
  repositories does (audit 2026-12-07).
- 🔴 **Bad:** A capability plugin that called another plugin's tool from a job or a route
  without `depends_on`, or any kernel tool there, is refused. So is a plugin that used an
  agent's reach from a turn of an agent that does not hold it. No published plugin does.
- 🔴 **Bad:** Accepted residual risks. (1) A system module chooses the agent it names; that is
  the trust `agentEnvelope@1` already places in it, bounded by that agent's grants.
  (2) `depends_on` is the plugin's own declaration, and an update may add an entry without a
  new confirmation; a dependant already inherits its parents' configuration and secrets, so
  the tool reach adds little, but it is not an operator grant. (3) A refusal tells the caller
  which rule refused, which also tells it that a tool exists and whether the agent holds it;
  a plugin in an agent's turn learns the same from the agent's offered tools.
- ⚪ **Neutral:** Two kernel-private scopes exist next to the turn scope: the agent turn and
  `actingAgent`. Each is entered in the kernel only and ends explicitly. A consumer that
  abandons a streamed turn without closing it leaves that turn open until it is collected.
- ⚪ **Neutral:** This record changes what `ctx.tools.invoke` reads. Other readers of the turn
  scope keep reading `agentSlug`; moving them onto the agent turn is a follow-up.
- ⚪ **Neutral:** Follow-ups: the operator grant for kernel capabilities (ADR-0407); the
  `ui-orchestrator` release that names its agent (`idaria-ui-support`); the review of the
  other published services; retiring `agentToolInvoker@1`; the remaining readers of
  `agentSlug`.

## Pros and Cons of the Options

### A — Agent's grant with an agent, declared dependency without

- 🟢 Same question on every dispatch path; the base-only default and the facilitator rule come
  for free.
- 🟢 Agent-less work on a declared dependency stays possible.
- 🔴 Needs the kernel to know the agent: its own record of the agent turn, a scope for the
  fast lane, and an option through which the canvas helper names it.

### B — Manifest only

- 🟢 Static, no ambient state.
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

### K1 — Kernel capabilities by manifest declaration

- 🟢 Lets a plugin run, say, the sandbox from a job.
- 🔴 Self-declared, silently extendable by an update, invisible at install.

### K2 — No kernel tool without an agent, for good

- 🟢 Nothing to consent to, nothing to forge.
- 🔴 Closes a use the issue named as wanted.

### K3 — Refused until an operator confirmed the declaration

- 🟢 The plugin says what it needs, the operator agrees to exactly that, and a wider
  declaration asks again.
- 🔴 One more grant kind and one more dialog; lands in its own record (ADR-0407).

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
- Code: `decideToolInvoke` (`middleware/src/platform/toolInvokeGrant.ts`),
  `createToolInvokeGate` (`middleware/src/platform/toolInvokeGate.ts`), the `invoke` accessor
  and `services.provide` in `middleware/src/platform/pluginContext.ts`,
  `BUNDLED_ONLY_SERVICE_NAMES` (`middleware/src/platform/pluginServiceGrants.ts`),
  `ToolInvokeOptions` (`middleware/packages/plugin-api/src/pluginContext.ts`),
  `openAgentTurn` / `currentAgentTurn` / `runGeneratorInAgentTurn`
  (`middleware/packages/harness-orchestrator/src/turnContext.ts`), `actingAgent`
  (`.../src/actingAgent.ts`), `Orchestrator.holdsPlugin`, the turn entry points of
  `Orchestrator` and `CliChatAgent.captureTurnContext`.
- A legacy package of the retired kind `extension` counts as a system module here, as it does
  for `agentEnvelope@1` (`effectiveKind`).
- Tests: `middleware/test/toolInvokeGrant.test.ts`,
  `pluginContextToolsInvokeGrants.test.ts`, `fastLaneActingAgent.test.ts`,
  `fastLaneGrantEndToEnd.test.ts`, `orchestrator/agentTurn.test.ts`,
  `cliAgentTurn.test.ts`, `pluginCatalogOrigin.test.ts`, and the ADR-0393 block of
  `pluginServiceGrantGate.test.ts`.
