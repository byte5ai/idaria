# 0407 — A plugin runs a kernel capability without an agent only on an operator grant

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner (byte5), decision of 2026-12-07 on issue #2417 ("F12": the way for a
  plugin that needs a kernel capability outside an agent is a manifest declaration plus an
  operator confirmation; a declaration alone never suffices)
- **Supersedes:** none. Fills the opening
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) left in its section "No kernel
  tool without an agent" ("If one does, the way is an operator grant per plugin, as for
  `permissions.sql`, decided in its own record").

## Context and Problem Statement

ADR-0393 decided that `ctx.tools.invoke` runs a kernel tool only for an agent that holds it
(K2): with no agent, no kernel tool runs, base modules included. It rejected a plain manifest
declaration (K1) because a manifest line is the plugin author's own statement, an update can
add it without anyone seeing it, and the install dialog did not show it.

The owner decided that a plugin may still have such a capability, but only the way a plugin
gets a database (`permissions.sql`, [ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md))
or an unauthenticated route (`permissions.public_paths`, [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md)):
the manifest asks, the operator answers, the kernel enforces the answer.

How does a plugin ask for a kernel capability it uses with no agent, how does the operator
grant and revoke it, and what happens to the grant when the plugin changes version or leaves
the instance?

## Decision Drivers

- A declaration is a request, never a grant. Nothing the plugin ships can widen what it may do.
- The operator sees exactly what is asked, at install and at update, and answers per item.
- A new version never inherits more than the operator confirmed for the old one, and an old
  confirmation never comes back to life for a later version that asks again.
- One consent surface. Operators already answer `sql` and `public_paths` in one place; a second
  dialog for the same kind of question splits one decision into two half-states.
- ADR-0366 and ADR-0393 stay whole: inside an agent's call that agent's grants decide and
  nothing else; agent-bound kernel tools and model-only tools never run through
  `ctx.tools.invoke`.

## Considered Options

How the grant is held:

- **A — A third grant of the existing consent surface**, one row per plugin and capability
  (`plugin_kernel_capability_grants`), read with the manifest like `public_paths`
- **B — A confirmation flag on the install job**, stored with the installed plugin
- **C — A pseudo-agent per plugin** whose `agent_plugins` rows carry `kernel:<capability>`

What an update that asks for a new capability does:

- **U1 — The update needs a confirmation that names the new capabilities; it grants nothing.**
  The new capabilities stay "requested, not granted" until the operator grants them.
- **U2 — Confirming the update grants them**
- **U3 — Nothing at update time;** the grants panel shows them afterwards

## Decision Outcome

Chosen: **A** with **U1**.

### The declaration

`permissions.kernel_capabilities` in `manifest.yaml` is a list of grant ids of kernel
capabilities, the same ids an agent is granted with (`kernel:<capability>`, ADR-0366, e.g.
`kernel:sandbox`). The catalogue loader validates it when it reads the manifest
(`parseKernelCapabilitiesDeclaration`, `middleware/src/platform/pluginKernelCapabilityGrants.ts`,
called from `extractPermissions`) and keeps the valid entries in
`permissions_summary.kernel_capabilities`. An entry that is not the id of a capability on the
list below is dropped with a warning. Dropping is the safe direction and matches the loader's
rule for `sql` and `public_paths`: a dropped entry is one capability fewer, never one more.

**Which capabilities a plugin may be granted** is a hand-kept list
(`AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES`), not every capability of ADR-0366. A capability
qualifies only when its tools can run through `ctx.tools.invoke` at all and its handlers have
a defined owner for a call without a turn. A review of the handlers on 2026-12-07 found:

| Capability | Without a turn | Grantable |
|---|---|---|
| `sandbox` (`execute`) | can be given an owner: a sandbox of the plugin's own (below) | yes |
| `publish`, `selfExtension` | no owner of the plugin's own without a turn | no |
| `processMemory`, `routines`, `triggers`, `transcription` | need a turn and a person | no, no use |
| `calendar` | acts for a signed-in person, runs only in an agent's own tool loop | no |

A capability joins the list in a later change that gives it an owner for the agentless call and
says so in a record that amends this one. A new kernel capability is therefore never grantable
to a plugin by default.

### The sandbox of a plugin

A plugin granted `kernel:sandbox` runs `execute` in a sandbox of its own. When the gate
allows a call through this grant, the kernel states the sandbox scope `plugin:<plugin id>`
itself, whatever turn the call happens to run in; the plugin cannot choose or name it, and the
scope prefix `plugin:` is reserved: `execute` and `publish` refuse a turn whose scope falls
into it, so no conversation can share a plugin's sandbox. One plugin therefore never
sees another plugin's or an agent's sandbox, and an agent never sees the plugin's. The command
rules of the sandbox apply as for every caller; the operator's switch for the sandbox
(`sandbox_execute_enabled`) still decides whether the tool exists at all.

What the operator grants is code execution: commands of the plugin's choosing in a persistent
container, with the network reach the sandbox profile gives it. The install step and the grants
panel say so.

### The grant

The operator answers on the one consent surface of a plugin,
`GET|PUT /api/v1/admin/runtime/installed/:id/grants`
(`middleware/src/routes/runtimeGrants.ts`):

- The view carries `declared.kernel_capabilities`, `granted.kernel_capabilities` and, for
  grants whose declaration is gone, `orphaned_kernel_capabilities`. `missing[]` gains
  `{ kind: 'kernel_capability', capability }` for each declared, ungranted capability; the
  install job's `activation_state.missing` carries the same list (one derivation,
  `plugins/grantGap.ts`).
- `PUT { kernel_capabilities: [...] }` is the complete granted set, like `public_paths`:
  an absent key leaves the grant alone, an entry left out is revoked. Consent never exceeds the
  declaration: an id the manifest does not declare is refused
  (`runtime.kernel_capability_not_declared`). The granting identity comes from the session.
- One row per plugin and capability in `plugin_kernel_capability_grants` (migration 0137),
  with who granted it and when.
- Each change writes the existing `plugin.grants_change` audit row; its before and after
  snapshots now carry `kernel_capabilities`.
- A missing kernel-capability grant does not fail the activation. The plugin runs; the
  ungranted capability is refused when it is used (ADR-0393's refusal). This is the
  `public_paths` behaviour, not the `sql` one, because nothing the plugin needs to start is
  missing.

### What is in effect

**In effect is what the installed manifest declares and the operator granted**, and nothing
else. The gate reads it on every call it would allow through it (`readKernelCapabilityGrant`),
so a grant or a revoke counts from the next call, without waiting for a re-activation. A read
that fails answers "nothing granted".

A grant survives a version change only for a capability both versions declare. When a package
of a plugin is ingested, the kernel deletes, before it swaps the version in, every grant row
of that plugin except those (`PackageUploadService.ingest`, step `9a''`); for a plugin that is
not installed it deletes them all. A delete that fails fails the ingest
(409 `package.grant_cleanup_failed`; the installed version keeps running, with at most fewer
grants). So a version that drops a capability ends its grant, and a
row left over from an earlier version never answers a later request. Activation repeats the
clean-up as a best effort (`pruneUndeclaredKernelCapabilityGrants`), which covers bundled
modules whose version comes with the image.

A revoke on the consent surface is one statement that fails loudly; it is never reported as
done when the row could not be deleted.

The gate of ADR-0393 consults the grant at exactly one point: a call that runs for no agent,
for a kernel tool of a capability the calling plugin holds an operator grant for. It does not
widen any other case:

- A call that runs for an agent (named by a system module, stated by kernel code, or inside
  the turn of an agent that holds the calling plugin) is decided by that agent's grants alone.
  A plugin's operator grant is the plugin's own reach, not the agent's. Code of a plugin that
  runs inside the turn of an agent that does not hold it acts on its own account (ADR-0393),
  so its grant applies there, and the call still runs in the plugin's own sandbox, never in the
  turn's.
- Agent-bound kernel tools and `modelDispatchOnly` tools are refused before the grant is read.
- Base modules are not capabilities, so they cannot be granted; with no agent they stay refused.

### Install, update, uninstall

- **Install:** the install wizard's permission step lists the declared capabilities with their
  display names and tools. Unlike `sql` and `public_paths`, they start **unticked**: the
  operator ticks each one. A capability with no agent behind it acts for no person, so the
  default answer is no.
- **Update (U1):** an update of an installed plugin whose new version declares a capability
  the installed version did not is refused with the existing update confirmation
  (`package.archetype_confirmation_required`, reason `adds_kernel_capabilities`, details
  `kernel_capabilities`). The update dialog names them. Confirming the update installs the
  version and grants nothing: the new capabilities appear as "requested, not granted" in the
  grants panel. The capabilities granted for the old version stay in effect while the new
  version still declares them; a capability the new version newly asks for starts ungranted
  even if an earlier version once had it.
- **Hub updates:** the kernel has no automatic plugin update today. Any future automatic path
  runs through the same ingest and the same reading of the grant, so it can never grant a
  capability; at most it is refused or leaves the capability ungranted.
- **Uninstall:** all of the plugin's kernel-capability grants are deleted with its other
  grants and listed in the uninstall audit row. A fresh install deletes every grant of its id
  before it activates and fails if it cannot, so a reinstall asks again.
- **Revoke:** the operator unticks the capability in the grants panel; the next call is
  refused.

### Bundled modules

Not exempt. A bundled module that needs a kernel capability without an agent declares and is
granted like any plugin. No bundled module needs one today; an exemption would be a rule by
origin that ADR-0393 avoided for kinds.

### Consequences

- 🟢 **Good:** A plugin can use a kernel capability from a job or a route, and only after an
  operator granted exactly that capability to exactly that plugin, visibly and revocably.
- 🟢 **Good:** One consent surface and one audit action for all three plugin grants.
- 🟢 **Good:** No grant outlives its declaration, so an old confirmation is never reused for a
  later request.
- 🔴 **Bad:** An operator who confirms an update must still grant its new capabilities in a
  second step; until then the plugin's agentless use of them is refused.
- 🔴 **Bad:** Only the sandbox is grantable today. A plugin that needs another capability
  without an agent waits for a change that gives that capability an owner without a turn.
- 🔴 **Bad:** Accepted residual risk: once granted, the plugin decides when and with which input
  it runs the capability, within that capability's own limits and in its own sandbox. For the
  sandbox that is code execution with the network reach of the sandbox profile, which is wider
  than the plugin's own declared network permissions. That is what the operator grants, the
  dialog says so, and the audit row records who did.
- ⚪ **Neutral:** The plugin's sandbox container is torn down on uninstall, on a fresh install
  under the same id, and whenever the `kernel:sandbox` grant ends (revoke on the consent
  surface, or an update that drops or asks anew for it), best effort and logged
  (`createPluginSandboxTeardown`, #2522). A container that cannot be removed stays listed in
  `/admin/sandboxes`.
- ⚪ **Neutral:** Migration 0137 adds one table. The admin UI shows the declaration in the
  plugin's manifest panel, the install step, the update dialog and the grants panel.

## Pros and Cons of the Options

### A — A third grant of the consent surface

- 🟢 Reuses the route, the audit action, the uninstall purge and the `missing[]` derivation.
- 🟢 Per-item rows make "new in this version" fall out of the data.
- 🔴 One more table.

### B — A flag on the install job

- 🟢 No new table.
- 🔴 One flag cannot say which capabilities were confirmed; an update adding one would silently
  ride on it.

### C — A pseudo-agent per plugin

- 🟢 Reuses `agent_plugins` and the agent's grant check.
- 🔴 Invents agents that are not virtual employees (ADR-0012) and would show up in every agent
  list, and it blurs "what the agent may do" with "what the plugin may do".

### U1 — Confirm the update, grant separately

- 🟢 The update dialog shows the request; granting stays the one explicit act on the one surface.
- 🔴 Two steps.

### U2 — Confirming the update grants

- 🟢 One step.
- 🔴 Mixes "install this version" with "give it this reach"; the update confirmation is also
  answered by people who only want the bug fix.

### U3 — Nothing at update time

- 🟢 No refusal.
- 🔴 The operator learns about the request only by looking at the grants panel.

## More Information

- [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) — the gate this record adds one
  case to; [ADR-0366](0366-the-instance-default-agent-holds-only-the-base-modules.md) — kernel
  capabilities and their grant ids; [ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md)
  and [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md) — the precedents;
  [ADR-0048](0048-one-ingest-pipeline-and-error-contract.md) — the one ingest pipeline the
  update confirmation lives in.
- Code: `runInPluginSandbox`, `currentPluginSandboxScope`, `isReservedPluginSandboxScope`
  (`middleware/packages/harness-orchestrator/src/tools/pluginSandboxScope.ts`, read by
  `resolveSandboxScopeKey` in `sandboxScopeKey.ts`, which `execute`, `publish` and
  `publish_rollback` share), `parseKernelCapabilitiesDeclaration`, `AGENTLESS_GRANTABLE_KERNEL_CAPABILITIES`,
  `readKernelCapabilityGrant`, `pruneUndeclaredKernelCapabilityGrants`
  (`middleware/src/platform/pluginKernelCapabilityGrants.ts`), `PluginKernelCapabilityGrantStore`
  (`middleware/src/platform/pluginKernelCapabilityGrantStore.ts`),
  `readGrantGap` (`middleware/src/plugins/grantGap.ts`), `registerGrantRoutes`
  (`middleware/src/routes/runtimeGrants.ts`), `updateConfirmationReasons`, `addedKernelCapabilities`
  (`middleware/src/plugins/archetypeUpdateConfirmation.ts`), the prune step `9a''` of
  `PackageUploadService.ingest`, `decideToolInvoke`
  (`middleware/src/platform/toolInvokeGrant.ts`), migration
  `middleware/migrations/0137_plugin_kernel_capability_grants.sql`.
- Follow-ups (#2521–#2524, no change to the decision): a call of `execute`, `publish` or
  `publish_rollback` outside any turn is refused unless the kernel states the scope, and the
  publish tools check ownership with or without sharing (#2521); the sandbox teardown above
  (#2522); the grant is read only for a call on the plugin's own account and gives up after
  `KERNEL_CAPABILITY_GRANT_READ_TIMEOUT_MS`, failing closed (#2523); `onMigrate` runs without
  the operator grant, because the hook runs before the operator confirmed the new version
  (`createMigrationContext`, #2524).
