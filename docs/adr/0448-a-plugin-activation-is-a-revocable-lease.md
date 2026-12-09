# 0448 — A plugin activation is a revocable lease

## Status

Proposed

- **Date:** 2026-12-09
- **Deciders:** Kernel maintainers (issue #2733, follow-up of #2732)
- **Supersedes:** none. Extends [ADR-0046](0046-activation-soft-fail-circuit-breaker-and-typed-result.md)
  (budgets and rollback of a failed activation) by what happens after the rollback, and
  gives channel plugins the time bound the tool runtime already had.

## Context and Problem Statement

A runtime hands a plugin's `activate()` a context (`ctx`) and, for a channel, a `coreApi`.
Both register into kernel-wide registries keyed by the plugin id: routes, services, tools,
jobs, UI routes, status, notification handlers and channel-type claims. A failed activation
is rolled back by plugin id (ADR-0046, #2732). Nothing stopped the activation from
registering again after that rollback: a promise the plugin did not await, or an
`activate()` that outlived the tool runtime's 10 s budget, still held a working context.
Its late registrations then took effect, or took a name away from the retry that already
ran under the same id. The same problem kept channel activations without a time bound: a
time bound tried in #2732 was reverted, because a timed-out activation could keep
registering and closing its late handle could touch state the retry shares.

How does a runtime make sure that an activation it gave up on can no longer change kernel
state, and when may it close the handle such an activation returns late?

## Decision Drivers

- A rollback must be final: nothing the rolled-back activation does later may take effect.
- A retry under the same id must keep what it registered.
- A channel's `close()` can act on external state (a bot registration, a socket) that its
  successor shares; closing a stale handle must not break a running successor.
- A hanging `activate()` must not block later activations of the same plugin forever.
- The plugin API stays as it is: no new member, no SDK release.

## Considered Options

- **A — Revocable lease per activation.** Each activation gets a lease with a generation.
  The context and the scoped `coreApi` check it before every registering call. The runtime
  revokes it on rollback, timeout and deactivation.
- **B — Release by plugin id again when a late handle arrives.** Keep contexts as they
  are; when a timed-out activation settles, release everything of the plugin id again.
- **C — No time bound for channels.** Keep the state after #2732: a hanging activation
  blocks later activations of the channel until restart (fails closed).

## Decision Outcome

Chosen option: **A**, because it is the only option that makes a rollback final without
touching what a retry under the same id registered.

- **One lease per activation** (`middleware/src/plugins/activationLease.ts`). The tool
  runtime and the channel registry begin a lease when an activation starts; it carries a
  generation that grows with every activation. A plugin holds at most one current lease.
- **What a revoked lease refuses.** Every registering call through the context of that
  activation throws `ActivationRevokedError` (`code: 'activation_revoked'`) and registers
  nothing: `ctx.services.provide` and `replace`, `ctx.tools.register` and
  `registerHandler`, `ctx.routes.register`, `ctx.jobs.register`,
  `ctx.notifications.registerChannel`, `ctx.uiRoutes.register` and `registerNav`,
  `ctx.status.report`. `ctx.status.clear` becomes a no-op instead, because a plugin's
  `close()` calls it. On the scoped `coreApi` every `register*` member throws, events are
  dropped, a turn is refused and no channel type is claimed. `claimChannelType`, which
  kernel services use for a channel plugin (`holdsChannelType`), claims only for a plugin
  whose activation runs or is active, and the await facade (`conductorAwaitResolver@2`)
  answers for a channel plugin only while it holds a live lease. The lease refuses
  registrations and their dispose handles only: reads (`ctx.services.get`, `ctx.config`, …) and actions
  (`ctx.events.emit`, `ctx.notifications.send`, `ctx.http`, `ctx.llm`, memory and graph
  writes, `ctx.tools.invoke`) are not refused.
- **Dispose handles belong to the activation too.** The handle a registering `ctx` call
  returned is a no-op once the lease is revoked: the runtime has released everything by
  plugin id by then, and a late dispose must not take the name a retry registered again.
  The tool registry and the job scheduler also remove only the entry a handle was issued
  for, as the other registries already did.
- **When a lease is revoked.** On a failed activation before its rollback, on a timeout,
  and on a deactivation after the plugin's `close()` returned or ran out of time (so `close()` can still use
  its context to tear down). After that, the runtime releases by plugin id once more,
  which takes what `close()` forgot or registered while closing.
- **Time bounds.** A tool plugin's `activate()` keeps 10 s (ADR-0046). A channel's
  `activate()` gets 30 s (`CHANNEL_ACTIVATE_TIMEOUT_MS`), because a channel connects to its
  platform while it activates. A timeout is a failed activation with the same rollback.
  `close()` has 5 s in both runtimes (`CLOSE_TIMEOUT_MS`), and so has closing a plugin's own
  database pool, which waits for clients the plugin still holds. A timeout there is logged
  and the deactivation goes on, because every later call for the id waits for it.
- **A late handle.** A handle a timed-out activation returns later is closed only when no
  newer activation of the same plugin runs or is active (no live lease); otherwise it is
  left open and logged. A late failure is logged. Neither is swallowed.
- **One lifecycle call per id at a time.** A second `activate()` of an id joins the running
  one, and a second `deactivate()` joins the running one, in both runtimes. `deactivate()`
  waits for a running activation to settle and then takes down what came up; `activate()`
  waits for a running deactivation and then starts. A deactivation revokes the lease it
  found, never a newer one. So a hot swap during an activation, or two overlapping
  restarts, leave one running instance. The plugin's own steps are time-bounded
  (`activate()`, `close()`, and in the tool runtime each `selfExtend.apply`); the kernel's
  own steps (migrations, registry writes, the runtime's activation hooks) are not, so a
  hanging database call holds the calls that wait for it.
  The install paths call `deactivate()` without asking `isActive()` first, which reads
  `false` during an activation.
- **An uninstall wins over a restart.** A restart is two calls, `deactivate()` and then
  `activate()`, and the runtime cannot tell its second call from a new install. The install
  service can: from the start of an uninstall until the registry entry is gone it marks the
  plugin, and both runtimes ask `mayActivate` right before an activation starts. It is
  `false` for a marked plugin and for one that is not installed; the call is refused with
  `ActivationNotAllowedError` (`code: 'activation_not_allowed'`). An activation that already
  runs is taken down by the uninstall's own `deactivate()`. A failed uninstall lifts the
  mark; a second uninstall of the id joins the first. A `deactivate()` that is no uninstall
  (a provider switch) has no such precedence: when it overlaps a restart, the restart's
  `activate()` comes last and the plugin is up.
- **Release steps.** Every release step (rollback and deactivation) runs in its own `try`
  and is logged by name when it fails, so one failing step does not skip the others.
  Notification handlers carry the registering plugin's id and are released by it.

### Consequences

- 🟢 **Good:** A rollback is final. A retry keeps its routes, services, tools and claims
  even while a timed-out activation of the same plugin is still running.
- 🟢 **Good:** A hanging channel activation no longer blocks the channel until restart.
- 🟢 **Good:** No change to the plugin API; a plugin that registers only inside its
  activation never meets the new error.
- 🔴 **Bad:** A plugin that registers from a timer or callback after its activation ended
  now gets an exception where the call used to work. This is the intended contract, but it
  is a behaviour change for such a plugin.
- 🔴 **Bad (accepted residual risk):** the lease refuses registrations through `ctx` and
  `coreApi`, not what a revoked activation does otherwise. Its actions (events,
  notifications, outbound calls, memory and graph writes) still run as the plugin. Kernel
  services are bound to the plugin id (ADR-0446), not to the activation: a service the
  activation resolved before the lease was revoked, or resolves afterwards through
  `ctx.services.get`, still acts as the plugin. That includes kernel services that keep a
  registration of their own (renewers, deleters, batch jobs, message listeners, channel
  directory entries), also when the ended activation removes one. The
  channel-type checks (`claimChannelType`, the await facade) fail closed only while no
  activation of the plugin runs or is active. Binding services to an activation needs the
  lease in `ServiceCaller`, a plugin-api change; that is a follow-up.
- 🔴 **Bad (accepted residual risk):** a `selfExtend.apply` that runs out of time is logged
  as failed, but the plugin's activation is still live, so its context is too. What that
  apply registers later takes effect, as the plugin's own and for an extension an operator
  approved, and goes with the plugin's next deactivation. Its late dispose handle is not
  kept.
- 🔴 **Bad:** A `close()` that runs out of time may still be running when the next
  activation starts, and can meet it on external state both use.
- 🔴 **Bad:** A handle left open because a newer activation holds the plugin keeps
  whatever it holds outside the kernel (timers, sockets, a polling loop that competes with
  the successor for the same updates) until the process ends. Closing it could break the
  successor; leaving it open is the lesser harm. The check runs once, before the late
  `close()`; a newer activation that starts while that `close()` runs (up to 5 s) can still
  meet it on shared external state.
- ⚪ **Neutral:** Plugin code runs in the kernel process (ADR-0411). The lease guards
  against mistakes and late calls of honest code, not against a plugin that bypasses its
  context.

## Pros and Cons of the Options

### A — Revocable lease per activation

- 🟢 Refuses the late call itself, so nothing has to be cleaned up after it.
- 🟢 Tells the late activation apart from the retry, which share the plugin id.
- 🔴 Every registering surface needs the check; a new surface has to add it.

### B — Release by plugin id again when a late handle arrives

- 🟢 No change to the context.
- 🔴 Releasing by plugin id also removes what the retry registered under the same id.
- 🔴 Late registrations take effect until the late handle arrives, which may be never.

### C — No time bound for channels

- 🟢 No risk from a late activation, because there is none.
- 🔴 A hanging activation blocks the channel until the next restart, and hot swaps and
  uninstalls during an activation still leave an inconsistent state.

## More Information

- Issue #2733; PR #2732 (rollback and in-flight join for channel activations, time bound
  reverted there for the reason above).
- Code: `middleware/src/plugins/activationLease.ts`, `middleware/src/plugins/toolPluginRuntime.ts`,
  `middleware/src/channels/channelRegistry.ts`, `middleware/src/channels/scopedCoreApi.ts`,
  `middleware/src/platform/pluginContext.ts`, `middleware/src/platform/notificationRouter.ts`,
  `middleware/src/plugins/installService.ts` (`mayActivate`).
- Tests: `middleware/test/channelActivationLease.test.ts`,
  `middleware/test/toolPluginRuntimeActivationLease.test.ts`.
- Related: [ADR-0046](0046-activation-soft-fail-circuit-breaker-and-typed-result.md),
  [ADR-0135](0135-channel-plugin-contract-and-channel-type-ownership.md) (channel plugin
  contract, first claim owns a type),
  [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md)
  (channel-type claims), [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0446](0446-plugin-facing-services-bind-to-the-caller.md).
