# 0409 — A turn's identity is the kernel's: the agent turn carries it, and a plugin names the user only for a channel it holds

## Status

Accepted; superseded in part by [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md) (rule 3, facade path: `turnContext@1.isUnattended()` no longer reads the scope) and partially superseded by [ADR-0447](0447-only-holders-the-kernel-built-write-kernel-turn-state.md) (rule 1 for the CLI backend and the fast lane, in effect with the later step of ADR-0447 rule 5)

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md)
  in part: `CoreApi.handleTurnStream` refuses a turn that states the origin of a channel type
  another plugin holds, instead of running it with the origin dropped (rule 6). Closes the follow-up
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) left open ("other readers of
  the turn scope keep reading `agentSlug`"). Issues #2507, #2525, #2526.

## Context and Problem Statement

The turn scope (`TurnContextValue`) is published to plugins as the `turnContext` service,
including `run`. It carries identity fields: `agentSlug`, `userId`, `resolvedIdariaUserId`,
`accountUserId`, `mcpUserKey`, `mcpUnattended`. Kernel code read reach and ownership decisions
from them: the per-agent memory namespace of `ctx.memory`, the token identity of `ctx.mcp`,
routines, triggers, `deliver_data`, the credential broker, the attribution of process memory,
and every handler reached through `ctx.tools.invoke`. A plugin can run code under a scope of
its own making, and the orchestrator inherited `mcpUserKey` from the scope a plugin-stated
turn was called in.

Two more inputs came from plugins. `chatAgent@1` took `userId` from any calling plugin, and a
turn without an origin reads `userId` as the canonical idaria user id. It also passed
`fastLaneCall` through, which the verifier counts as evidence.

ADR-0393 moved the grant question ("whose turn is this?") to a record the kernel keeps. Who
answers "which agent, which person" for everything else, and what may a plugin state about
the user of a turn it starts?

## Decision Drivers

- Agent and person decide reach: memory namespace, MCP token, credential account, attribution.
  One answer, kept where plugins cannot write.
- Published plugins must keep working: no plugin-api or channel-sdk change, no version bump.
- Plugins legitimately run code under `turnContext.run`; the scope stays a shared object.
- Same precedence as the grant check of ADR-0393, so grant and identity never name two agents.
- Channel-type ownership (ADR-0135, ADR-0302) is the one statement of who may name a sender.

## Considered Options

Identity of the work in progress:

- **A — Identity on the kernel's agent turn;** the scope is rebuilt for `ctx.tools.invoke`;
  deciding readers move to the kernel's record.
- **B — Freeze the published turn scope.**
- **C — Remove `run` / `enter` from the published `turnContext` service.**

The user of a plugin-stated turn:

- **U1 — Only the holder of the turn's channel names the user;** otherwise the kernel's, or none.
- **U2 — Drop `userId` from every plugin turn without an origin.**
- **U3 — Leave it.**

`fastLaneCall`:

- **F1 — Never taken from a plugin.**
- **F2 — Taken from system modules.**

## Decision Outcome

Chosen: **A**, **U1** and **F1**. A moves the authority instead of policing a shared object,
U1 follows the trust ADR-0302 already places in channel plugins, and F2 would protect a
producer that does not exist.

1. **The agent turn carries the identity.** `openAgentTurn(grants, identity)` and
   `actingAgent.run(grants, fn, identity)` take an `AgentTurnIdentity` (`agentSlug`, `userId`,
   `resolvedIdariaUserId`, `accountUserId`, `mcpUserKey`, `mcpUnattended`) that the kernel
   computed at turn start. It is frozen. Orchestrator `chat` / `chatStream` pass the values
   they compute; the subscription-CLI backend and the fast-lane wrapper take them from the
   scope they were called in, which is the kernel's (rule 5). `kernelTurnIdentity()` answers:
   the acting agent first, else the agent turn, else none — the precedence of ADR-0393's grant
   check. Kernel code only; not part of plugin-api or any published service.
2. **Handlers reached through `ctx.tools.invoke` run for the agent the grant decision ran them
   for**, in the kernel's record and in the turn scope alike (`runHandler`): a named agent as
   an acting agent with its slug and no person (so `kernelTurnIdentity()` and a nested grant
   check name it too); a call on the plugin's own account (`declared_dependency`, the
   operator grant of ADR-0407) outside every agent turn and acting scope (`runForNoAgent`),
   with the identity fields removed; otherwise the acting agent or the agent turn. Grant and
   identity never name two agents.
3. **Readers that decide reach or ownership read `kernelTurnIdentity()`, not the scope:**
   - `ctx.memory` and the plugin memory tool: the per-agent namespace. Outside any agent it is
     the `default` tree, as before.
   - `ctx.mcp`: the agent and the MCP token identity. The scope may add `mcpUnattended`, never
     lift it.
   - `manage_routine` context (agent, `mcpUserKey`), the trigger tools and `deliver_data` (agent).
   - The credential broker: agent and account. Its offer gate may still fall back to the
     scope; it decides nothing, the call asks again.
   - Process memory: the agent in a label's attribution, the creator id.
   - The MCP token provider of the kernel (`getToken`, `resolveIdentity`, `blockedReason`):
     inside an agent turn the kernel's `mcpUserKey`; outside one (a route, the public MCP
     path) the scope the kernel's entry point set.
   - The public MCP path keeps `currentDispatchCaller()` as fallback where it had one.
   - `mcpUnattended` is a restriction (ADR-0206): a scope may add it, no rebuilt scope drops it.
4. **A plugin names the user of a turn only for a channel it holds.** For `chatAgent@1`,
   including the `chatAgent` of a `channelResolver@1` answer, `userId` is kept only from a
   channel plugin (catalog kind `channel`) and only when nothing it stated was dropped: the
   origin or channel identity passed the ADR-0302 check, or it states neither (its origin-less
   turn is a turn of its own channel). A plugin of another kind never names the user, also not
   with an origin of the type derived from its own id. Otherwise the user is the kernel's: the
   agent turn's canonical user (`resolvedIdariaUserId`, never the raw channel id), else the sender of the
   turn the kernel's dispatcher handed out (`handedTurn.ts`; the dispatcher hands a turn to a
   channel's own service such as the canvas helper, a system module), with its channel identity,
   while that turn's stream runs. Without either there is no user. A replaced or dropped user is a `[security-audit]` log line.
5. **A plugin-stated turn does not inherit the identity of the plugin's scope.** The
   `chatAgent@1` facade and the scoped `CoreApi.handleTurnStream` run the kernel call in the
   caller's scope minus its identity fields (`scopeWithoutIdentity`). Other fields
   (`chatParticipants`, `abortSignal`, `captureRawToolResult`, …) pass as before.
6. **`CoreApi.handleTurnStream` refuses instead of dropping (refines ADR-0302).** A turn that
   states the origin of a channel type another plugin holds is refused. Before, it ran with the
   origin dropped and the sender kept, which made the sender a canonical id of a context-free
   turn. An API-key sender (`userRef` kind `custom` with the `key:` prefix, which the
   dispatcher turns into the `api` channel identity) is accepted only from `@idaria/channel-api`.
   Both refusals are `[security-audit]` log lines.
   The raw services that act on a caller-stated identity are closed to plugins: `mcp` (the host
   MCP service; plugins use `ctx.mcp`) is kernel-only, `consultation` (the broker takes asker,
   user and readers from its caller) is bundled-only (ADR-0393's list).
7. **`fastLaneCall` is never taken from a plugin** (#2526). Its only producer is the kernel's
   fast-lane wrapper (`wrapChatAgentWithFastPath`), which sits below the facade. The issue
   proposed an exception for the canvas helper. The helper does not set the field (checked on
   `idaria-ui-support` main `901fe41`), so there is no exception.

### Consequences

- 🟢 **Good:** "whose turn, which person" has one answer, kept outside plugins' reach.
- 🟢 **Good:** a plugin cannot move memory into another agent's namespace, use another person's
  MCP token or credential account, or name a canonical user from a job or a hook.
- 🟢 **Good:** the verifier's fast-lane evidence comes only from the kernel.
- 🔴 **Bad (accepted residual risk):** a channel plugin's origin-less `userId` is read as
  before, as the canonical id of a turn without origin. This is the trust ADR-0302 places in
  channel plugins (first claim wins). Follow-up: published channels state their origin
  (iMessage); then origin-less user ids can be refused (U2).
- 🔴 **Bad (accepted residual risk):** `agentEnvelope@1` hands a system module the kernel agent
  itself, not a facade (drift from ADR-0408). A system module that runs a turn there states its
  `userId` and `fastLaneCall`, and the turn inherits the identity fields of the module's scope
  (`mcpUserKey`). That is the trust ADR-0393 places in system modules. Follow-up: a facade for
  the envelope that applies rules 4, 5 and 7.
- 🔴 **Bad (accepted residual risk):** a plugin that runs code inside a turn reads the scope's
  copy of the identity fields and, where it runs in the turn's own scope object, can change it.
  The readers listed in rule 3 no longer follow such a change; readers not listed there still
  do: the bounded graph services read the turn's graph read boundary from the scope (ADR-0044),
  and a few attribution readers (long-running task owner, dataset viewer) read the scope.
  Follow-up: move the boundary onto the agent turn.
- 🔴 **Bad (accepted residual risk):** this record binds the plugin API, not code that goes
  around it. Plugins run in the kernel's process and can import the kernel's packages; the
  agent turn and the acting scope are module state of `@idaria/orchestrator`. ADR-0393 drew the
  same line, and process isolation for plugins is decided in [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md).
- 🔴 **Bad (accepted residual risk):** "channel plugin" is the installed manifest's kind. A
  plugin installed as a channel names the user of its origin-less turns (U1).
- ⚪ **Neutral:** the subscription-CLI backend and the fast lane take the identity from the
  scope they were called in, which seldom carries `resolvedIdariaUserId`; there a plugin that
  passes a turn on without holding its channel gets no user (fail closed), where in-process it
  gets the canonical one.
- ⚪ **Neutral:** on the subscription-CLI runtime, plugin memory written in a CLI agent's turn
  now lives in that agent's namespace, as on the in-process runtime; before, a turn without an
  agent in its scope (the web chat) wrote to the `default` tree. Notes written there before are
  not moved.
- 🔴 **Bad:** `NativeToolCallContext` (`toolCall` on the scope) is not rebuilt for
  `ctx.tools.invoke`. Handlers that need agent or person read the scope fields, which are.
- ⚪ **Neutral:** no plugin-api or channel-sdk type changes, no version bump. Teams, Telegram,
  Discord, Slack and WhatsApp state their origin; iMessage is a channel plugin; the canvas
  helper's ui-channel uses its own channel and its ui-orchestrator passes on a turn the kernel
  handed it. All keep working.
- ⚪ **Neutral:** a third-party plugin that stated a foreign origin through `handleTurnStream`
  (none known) now gets a refusal instead of a context-free turn.
- ⚪ **Neutral:** the caller principal of ADR-0032 is unchanged.

## Pros and Cons of the Options

### A — Identity on the kernel's agent turn

- 🟢 The authority sits in a store plugins cannot reach; the scope stays what it was for them.
- 🟢 One precedence for grant and identity (ADR-0393).
- 🔴 Every deciding reader has to be moved; a new reader of the scope fields is a new gap.

### B — Freeze the published turn scope

- 🟢 No reader has to move.
- 🔴 The scope carries mutable boxes that kernel and plugins fill during a turn; freezing breaks them.
- 🔴 Does not stop a plugin from running code under a scope it built itself.

### C — Remove `run` / `enter` from the published service

- 🟢 Plugins can no longer open a scope.
- 🔴 A breaking plugin-api change (a major); knowledge-graph plugins and others use it.
- 🔴 Kernel readers would still trust a shared object.

### U1 — Only the channel holder names the user

- 🟢 Reuses the ownership check of ADR-0302; no published channel changes.
- 🟢 A helper that passes a turn on keeps the user the kernel accepted for it.
- 🔴 A channel plugin's origin-less user id is still taken on trust.

### U2 — Drop `userId` from every origin-less plugin turn

- 🟢 No canonical id comes from a plugin at all.
- 🔴 Breaks iMessage 0.6.1, which states no origin. Possible once channels state origins.

### U3 — Leave it

- 🟢 No change.
- 🔴 Any installed plugin names the canonical user of a turn.

### F1 — `fastLaneCall` never from a plugin

- 🟢 One producer, below the facade; nothing to keep in step.
- 🔴 A future plugin-side fast lane needs a new decision.

### F2 — Exception for system modules

- 🟢 Would keep a system-module producer working.
- 🔴 No such producer exists; the exception would be an unused way in.

## More Information

- Related: [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) (grant check, system
  modules), [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md) (facades),
  [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md) (origin
  check), [ADR-0032](0032-tool-caller-principal-is-the-conversation-form.md) (caller principal,
  unchanged), [ADR-0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md),
  ADR-0206 (unattended entry points), ADR-0290 (account a turn speaks for), ADR-0044 (bounded
  graph services), ADR-0135 (channel-type ownership).
- Code: `middleware/packages/harness-orchestrator/src/turnContext.ts` (`AgentTurnIdentity`,
  `openAgentTurn`, `runInTurnScope`), `.../src/kernelTurnIdentity.ts`, `.../src/actingAgent.ts` (`runForNoAgent`),
  `middleware/src/platform/pluginContext.ts` (`tools.invoke`, `ctx.memory`, `ctx.mcp`),
  `middleware/src/platform/toolInvokeGate.ts` (`runHandler`), `middleware/src/platform/pluginServiceGrants.ts` (`mcp`, `consultation`),
  `middleware/src/channels/turnOriginGuard.ts` (`guardPluginStatedTurn`),
  `middleware/src/channels/scopedCoreApi.ts`, `middleware/src/channels/handedTurn.ts`,
  `middleware/src/channels/orchestratorDispatcher.ts`.
- Tests: `middleware/test/kernelTurnIdentity.test.ts`,
  `middleware/test/pluginStatedTurnIdentity.test.ts`, `middleware/test/turnOriginGuard.test.ts`.
