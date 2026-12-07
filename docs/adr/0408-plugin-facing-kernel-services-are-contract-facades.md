# 0408 — Plugin-facing kernel services are facades with exactly their SDK contract

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** —

## Context and Problem Statement

The kernel hands some of its own objects to plugins as services: `chatAgent@1` (the chat
agent a channel passes a turn to) and `channelResolver@1` (the routing decision for a
conversation key). Until now both reached a plugin as a `Proxy` over the kernel object: the
proxy rewrote the members that need a per-caller check (the turn origin, ADR-0302) and passed
every other property through. A plugin could therefore see more than the SDK types
(`ChatAgent`, `ChannelBindingResolver`, `ChannelResolveResult`) describe — kernel internals that
were never part of the contract and that later kernel changes could not see as public.

ADR-0044 already chose the other shape for the graph services: "methods a provider has beyond
the contract are not reachable". The question is whether that holds for every kernel service a
plugin resolves, and how it is kept.

## Decision Drivers

- The SDK types are the contract between the kernel and independently versioned plugins
  (ADR-0049, ADR-0135); what is not in them must not be reachable at run time either.
- A per-caller check in a pass-through wrapper only covers the members it knows; every member
  added later to the kernel object is exposed by default.
- Published channel plugins must keep working: they read the SDK fields only.

## Considered Options

- **A — Facade per service:** a new, frozen object with exactly the members of the SDK
  contract; answers are copied into the SDK's fields; functions are closures over the kernel
  object.
- **B — Keep the proxy, deny-list internals:** keep forwarding, block named properties.
- **C — Keep the proxy, rely on the SDK types:** a plugin that reads beyond the types is
  "unsupported".

## Decision Outcome

Chosen option: **A**, because only an allow-list fails closed for members the kernel adds later
and matches the precedent of ADR-0044.

- **Rule.** A kernel service handed to a plugin (directly, through `perCallerService`, or
  through a `decorateOnProvide` wrapper) is a facade with exactly the members of its SDK
  contract. It is never a `Proxy` or a reference to the kernel object. The kernel's own reads
  (`KERNEL_SERVICE_CALLER`) keep the kernel object.
- **`chatAgent@1`.** A plugin gets `{ agent }`, and `agent` has `chat`, `chatStream`,
  `holdsContentUntilVerdict`, and — when the kernel agent has them — `offeredToolNames` and
  `offeredToolDefinitions`. Every turn input passes the origin check of ADR-0302 first. Tool
  definitions are data copies; a definition's `invoke` is a kernel closure that repeats the
  checks a model turn makes on that tool (still this agent's tool, still offered, plugin ready
  and granted).
- **`channelResolver@1`.** A plugin gets `resolve` and, when the kernel has it, `resolveAgent`.
  The arguments are read once into plain values (the route context's string fields only). An
  answer carries only the fields of `ChannelResolveResult` (`decision`, `chatAgent`, `exclusive`,
  `notice`, `speaker`, `match`); `notice` and `speaker` are copies, `chatAgent` is the facade
  above.
- **Read once.** A turn a plugin states (`chatAgent@1` turn input, `CoreApi.handleTurnStream`)
  is copied into plain data before any check reads it; the identity fields (`origin`,
  `channelIdentity`, `userRef`) are cloned. The check and the kernel read the same values.
- **No replacement around the decorator.** A name the kernel decorates (`decorateOnProvide`:
  `chatAgent`, `channelResolver`, `processMemory`, `bulkPromotion`) cannot be `replace`d by a
  plugin; only the kernel may. Otherwise a plugin's object would sit in front of every consumer,
  the kernel's own reads included. For the same reason `chatAgent` and `channelResolver` may be
  `provide`d only by the agent runtime (`@idaria/orchestrator`); the decorator names its
  providers (`decorateOnProvide(…, { providers })`).
- **Kept by a test.** `middleware/test/pluginServiceFacades.test.ts` checks, for both services,
  that the facade has exactly the contract's members, that no kernel object is reachable through
  own properties, symbols, getters or prototypes, that writes on a facade change nothing in the
  kernel, and that the wrapper modules contain no `Proxy`.

### Consequences

- 🟢 **Good:** the SDK types and the run-time surface are the same; a member the kernel adds
  later is not visible to plugins until the contract names it.
- 🟢 **Good:** the published channel plugins (Teams, Telegram, Discord, Slack, WhatsApp,
  iMessage, the UI channel) and the canvas helper read only the members of these facades and
  keep working. (The canvas helper also looks for a bundle member beyond `{ agent }`; that has
  not been handed to plugins since ADR-0302 and is unchanged here.)
- 🔴 **Bad (accepted residual risk):** a facade is a contract boundary, not isolation. Plugins
  run in the kernel's process; code that patches shared built-ins can observe kernel calls in
  general. The facades avoid the obvious hooks (no `bind`, no `Proxy`), but process isolation
  for plugins is a separate decision.
- 🔴 **Bad:** a facade is a second place to touch when the SDK contract grows: a new member
  appears to plugins only once the facade maps it.
- ⚪ **Neutral:** other plugin-facing wrappers that still forward a kernel object follow the same
  rule when they are next changed; the test lists the two covered modules and grows with them.

## Pros and Cons of the Options

### A — Facade per service

- 🟢 Fails closed; matches ADR-0044.
- 🔴 The facade must follow every contract change.

### B — Proxy with a deny-list

- 🟢 Smallest change.
- 🔴 Fails open for every member added later; the deny-list drifts.

### C — Proxy, types only

- 🟢 No change.
- 🔴 The run-time boundary is wider than the contract; nothing keeps it.

## More Information

- ADR-0044 (bounded graph services), ADR-0049 (plugin-api semver), ADR-0135 (channel plugin
  contract), ADR-0302 (turn origin checked against the calling plugin).
- Code: `middleware/src/channels/pluginServiceFacades.ts`, `middleware/src/channels/turnOriginGuard.ts`,
  wiring in `middleware/src/index.ts`; the sub-agent tool check in
  `packages/harness-orchestrator/src/orchestrator.ts` (`invokeFastPathSubAgentTool`).
