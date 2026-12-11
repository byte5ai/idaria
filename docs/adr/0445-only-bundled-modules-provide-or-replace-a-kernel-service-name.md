# 0445 — Only bundled modules provide or replace a kernel service name

## Status

Accepted — superseded in part by [ADR-0462](0462-the-code-says-helper.md) (the reserved name family `subAgent:` is gone with `ctx.subAgent`)

- **Date:** 2026-12-09
- **Deciders:** Owner
- **Supersedes:** none. Narrows [ADR-0053](0053-service-access-by-declaration-one-provider-per-capability.md)
  for `provide` and `replace`; follows [ADR-0444](0444-kernel-services-without-a-plugin-contract-are-bundled-only.md),
  which left a uniform rule for these two verbs open.

## Context and Problem Statement

ADR-0053 keeps one provider per capability and lets a plugin register a name its manifest
declares. `services.provide` was not gated on a declaration at all: it "cannot take a name
away from anyone", because a second registration of a live name fails. `services.replace`
was gated like `get`, so a plugin that declared a name could wrap it.

The kernel publishes its own services under names in the same registry. Several of them are
published during boot only after the installed plugins have activated. Until then the name
is free, and the duplicate check protects whoever registers first, not the kernel. A
wrapper registered with `replace` answers every consumer of the name, the kernel's own reads
included. ADR-0393 and ADR-0444 close single names for plugins that are not bundled; the
other kernel names had no rule for these two verbs.

Which rule decides whether a plugin may publish or wrap a service name the kernel publishes?

## Decision Drivers

- A name the kernel publishes is the kernel's, whatever the order in which boot reaches it.
- Reading a kernel service stays a matter of the grant gate (ADR-0053, ADR-0408); this
  record does not change who may resolve a name.
- The rule must fail when a new kernel service is added without being covered, not rely on
  somebody remembering a list.
- Published plugins keep working.

## Considered Options

- **A — A static set of kernel-published names, kept complete by a test:** only a bundled
  module provides or replaces a name in the set.
- **B — Track kernel registrations in the registry at run time:** refuse `replace` on a name
  the kernel registered.
- **C — Publish every kernel service before plugins activate:** the duplicate check then
  protects the kernel.

## Decision Outcome

Chosen option: **A**, because it also covers the names the kernel publishes after plugins
activate, which a run-time record (B) cannot know yet, and it does not depend on a boot order
(C) that later changes can break silently.

- **Rule.** `KERNEL_PUBLISHED_SERVICE_NAMES` (`middleware/src/platform/kernelServiceNames.ts`)
  lists every service name the kernel registers with `serviceRegistry.provide`. A plugin that
  is not bundled may neither `provide` nor `replace` a name in the set, whatever its manifest
  declares, also while the name is still free.
- **Name families.** A name family the kernel reads as its own counts the same way
  (`KERNEL_SERVICE_NAME_PREFIXES`): `subAgent:<agentId>`, through which `ctx.subAgent`
  resolves an agent.
- **Kept complete by a test.** `middleware/test/kernelServiceNames.test.ts` parses every
  `.provide(…)` call in `middleware/src/`, whatever the registry variable is called, and
  resolves its name (a string literal or an exported string constant; an identifier that
  names two different strings fails). It fails when a registered name is missing from the set
  or the set lists a name nothing registers. A call that is not a kernel registration is
  listed in the test with its reason.
- **Names, not keys.** `provide` and `replace` judge a versioned key (`name@2`) by its
  capability name, as `get` does (#2090); a `replace` names the major the manifest declares.
- **"Bundled"** is the catalogue origin, as in ADR-0393 and ADR-0444.
- **Reading is unchanged.** A plugin that declares a kernel service with a plugin contract
  still resolves it through the grant gate and the facades of ADR-0408.
- **Names plugins publish and the kernel decorates** (`decorateOnProvide`, ADR-0408) are not
  kernel-published; their providers are named by the decorator.

### Consequences

- 🟢 **Good:** No plugin outside the image claims or wraps a kernel service, early or late in
  boot.
- 🟢 **Good:** A new kernel service is covered when it is added; the test fails otherwise.
- 🟢 **Good:** No published plugin breaks. Audit 2026-12-09: no plugin of this repository or
  of the sibling repositories (`idaria-*`) lists a kernel-published name under `provides`,
  and no plugin outside this repository calls `services.replace`.
- 🔴 **Bad:** The test reads the call sites syntactically. A registration whose name is
  computed at run time fails the test until it uses a literal or an exported constant.
- ⚪ **Neutral:** A bundled module still provides and wraps kernel names; the origin check
  of ADR-0393 is the only trust notion.

## Pros and Cons of the Options

### A — A static set kept complete by a test

- 🟢 Covers names published after plugins activate.
- 🟢 Drift fails in CI, not in production.
- 🔴 A list in the source, maintained by the test.

### B — Track kernel registrations at run time

- 🟢 No list.
- 🔴 Does not know a name before the kernel registers it, so an early `provide` still wins.

### C — Publish every kernel service before plugins activate

- 🟢 The existing duplicate check would suffice.
- 🔴 Several services depend on state that exists only after activation; reordering boot is
  a large change, and a later change could undo it unnoticed.

## More Information

- [ADR-0053](0053-service-access-by-declaration-one-provider-per-capability.md) (declaration
  and one provider per capability), [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)
  (what "bundled" means), [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (facades, decorated names), [ADR-0444](0444-kernel-services-without-a-plugin-contract-are-bundled-only.md)
  (bundled-only names).
- Code: `KERNEL_PUBLISHED_SERVICE_NAMES` and `KERNEL_SERVICE_NAME_PREFIXES` (`middleware/src/platform/kernelServiceNames.ts`);
  `services.provide` and `services.replace` (`middleware/src/platform/pluginContext.ts`);
  `serviceNameOf` (`middleware/src/platform/pluginServiceGrants.ts`).
- Tests: `middleware/test/kernelServiceNames.test.ts`, `middleware/test/pluginServiceGrantGate.test.ts`.
- Issue #2707.
