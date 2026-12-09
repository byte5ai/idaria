# 0444 — A kernel service without a plugin contract is bundled-only

## Status

Proposed

- **Date:** 2026-12-09
- **Deciders:** Owner
- **Supersedes:** none. Extends [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
  which left the review of the other kernel services open, for the services that have no
  plugin contract.

## Context and Problem Statement

An uploaded plugin that named `configStore@1` under `optional_requires` resolved the
kernel's agent store, writes included (#2705). The gate worked as written.
[ADR-0053](0053-service-access-by-declaration-one-provider-per-capability.md) grants every
name a manifest declares, and a manifest line costs an uploaded plugin nothing. ADR-0393
took two names out of that rule (`nativeToolRegistry`, `orchestratorRegistry`),
[ADR-0409](0409-a-turns-identity-is-the-kernels.md) added `consultation`,
[ADR-0436](0436-plugin-memory-files-keep-turn-labels-outside-a-turn-only-bundled-modules-read-them.md)
added `discretion`. Each was found one at a time.

An audit on 2026-12-09 went through every service name the kernel publishes
(`serviceRegistry.provide` in `middleware/src/index.ts`, and what the bundled agent runtime
`@idaria/orchestrator` publishes for it). 18 stores and registries without a plugin-api
contract went out raw to any plugin that declared them:

- `configStore`: the agent store (prompt, grants, routing and model settings per agent).
- `agentIdentityStore`: the agents' identities and composed prompts.
- `agentTeamsIdentityStore`, `agentTeamsInstallStore`: the agents' Teams identities and
  install records.
- `teamsDelegatedTokenStore`: the tenant's delegated Teams tokens.
- `teamsDelegatedSignInService`: the delegated sign-in for the tenant.
- `teamsProvisioningJobRunner`: the Entra and Teams provisioning jobs.
- `teamsProvisioningEventStore`: the provisioning timeline per agent.
- `teamsAppPackageAssetLoader`: the loader for an agent's Teams app package assets.
- `installedPluginConfigReader`: the non-secret config of installed plugins.
- `audienceGrants`: the field rights the kernel reads per call.
- `attachmentBindings`: the attachment bindings.
- `conductorChannelBindings`: the delivery bindings of the Conductor.
- `conductorEventRouter`: the Conductor's event router behind `ctx.events`.
- `turnHookRegistry`: the registry of turn hooks.
- `eventCatalogRegistry`: the catalogue of events plugins may emit.
- `llmProviderCatalog`: the catalogue of LLM providers.
- `humanNames`: the roster of user names.

Which rule decides, for a kernel service, whether a plugin that is not bundled may hold it?

## Decision Drivers

- A manifest line is the plugin author's own statement. It must not buy the kernel's own
  stores (ADR-0053, ADR-0393).
- The rule must answer for a service nobody has reviewed yet, not only for a list of
  findings.
- No new public contract is invented to close a hole.
- Published plugins keep working.
- A name closed for reading is closed for `replace` and `provide` as well.

## Considered Options

- **A — Bundled-only by rule:** a kernel service without a plugin-api contract goes into
  `BUNDLED_ONLY_SERVICE_NAMES`.
- **B — A narrow facade per service now** ([ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)).
- **C — Deny every kernel-registered name to plugins that are not bundled by default**
  (ownership in the registry; a name is opened explicitly).

## Decision Outcome

Chosen option: **A**. It closes the 18 names without breaking a published plugin and gives
the next kernel service a rule. C is the direction of the follow-up (#2707); it needs
contracts and facades for the services published plugins consume first.

- **Rule.** A kernel service with no plugin-api contract is bundled-only: its name is in
  `BUNDLED_ONLY_SERVICE_NAMES` (`middleware/src/platform/pluginServiceGrants.ts`). Only a
  module the image ships resolves, replaces or publishes it, whatever a manifest declares.
- **One entry closes four verbs.** `classifyServiceGrant` answers `kernel-only` for `get`,
  `getOptional` and `replace` (`ServiceNotDeclaredError`); `services.provide` in
  `middleware/src/platform/pluginContext.ts` refuses the name too, also while it is still
  free.
- **New services.** A new kernel service without a plugin contract joins the set before it
  is registered with `serviceRegistry.provide`.
- **Services plugins need.** A kernel service a plugin has a legitimate use for gets a
  plugin-api contract and a facade with exactly that contract (ADR-0408), or a bounded form
  ([ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md)). It is not opened by
  taking its name out of the set.
- **"Bundled"** is the catalogue origin, as in ADR-0393: the kernel found the package in the
  package store of its own image. A manifest cannot claim it; an uploaded package on a
  bundled id reads as installed (#789, #794), and a plugin the catalogue does not know gets
  nothing.
- **The set now holds** the four earlier names and the 18 above. The kernel's own reads
  (`KERNEL_SERVICE_CALLER`) are unchanged.

### Consequences

- 🟢 **Good:** An uploaded plugin reads, wraps or claims none of the 18, under `requires`,
  `optional_requires` or `provides`.
- 🟢 **Good:** Whether a new kernel service is plugin-facing is decided when it is added: it
  has a contract, or it is in the set.
- 🟢 **Good:** No published plugin breaks. Audit 2026-12-09: no plugin of the sibling
  repositories (`idaria-*`) declares one of the 18. Their readers are bundled:
  `@idaria/orchestrator`, `@idaria/orchestrator-extras` (`configStore` for the auto-memory
  switch since #2691, `llmProviderCatalog`, `installedPluginConfigReader`) and
  `@idaria/plugin-plan-runner` (`turnHookRegistry`), through their manifests or the bundled
  legacy rows.
- 🔴 **Bad:** The set is a list somebody has to remember. Nothing fails when a new kernel
  service is registered without an entry.
- 🔴 **Bad (accepted residual risk):** This record covers the services without a plugin
  contract that the audit found. Further kernel services are reviewed against this rule in
  a follow-up issue (#2707).
- ⚪ **Neutral:** A uniform rule for `replace` and `provide` on kernel-registered names
  outside the set is part of that review, as is the default of option C.

## Pros and Cons of the Options

### A — Bundled-only by rule

- 🟢 One line per name, all four verbs closed, no plugin-api change.
- 🟢 Reuses the origin check of ADR-0393; no second notion of trust.
- 🔴 Fails open for a kernel service nobody listed.

### B — A narrow facade per service now

- 🟢 Fails closed per member; the shape ADR-0408 and ADR-0044 chose.
- 🔴 None of the 18 has a contract or a consumer that is not bundled. A facade would invent
  a public contract nobody asked for and plugin-api would have to keep it (ADR-0049).

### C — Deny every kernel-registered name by default

- 🟢 Fails closed for a service nobody reviewed; no list to remember.
- 🔴 Breaks published plugins that consume a kernel service today, until each such service
  has a contract and a facade or a kind gate.
- 🔴 The registry does not record today which names are the kernel's; `@idaria/orchestrator`
  publishes `configStore` on the kernel's behalf.

## More Information

- [ADR-0053](0053-service-access-by-declaration-one-provider-per-capability.md) (the
  declaration gate this record narrows), [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)
  (the set and what "bundled" means), [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (facades), [ADR-0409](0409-a-turns-identity-is-the-kernels.md) (`consultation`),
  [ADR-0436](0436-plugin-memory-files-keep-turn-labels-outside-a-turn-only-bundled-modules-read-them.md)
  (`discretion`), [ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md) (the
  precedent for a narrow plugin form).
- Code: `BUNDLED_ONLY_SERVICE_NAMES`, `isBundledOnlyServiceName` and `classifyServiceGrant`
  (`middleware/src/platform/pluginServiceGrants.ts`); `services.get`, `getOptional`,
  `replace` and `provide` (`middleware/src/platform/pluginContext.ts`).
- Tests: `middleware/test/pluginServiceGrantGate.test.ts`. The ADR-0393 block lists the
  names explicitly, so dropping one from the set fails it; the #2705 block covers the
  `optional_requires` upload and the bundled `@idaria/orchestrator-extras` read.
- Issues #2705 (the finding) and #2707 (the follow-up review and the default of
  option C).
