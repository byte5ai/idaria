# 0458 — The plugin kind `extension` is gone; a package that still declares it is refused by name

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, two records.
  [ADR-0014](0014-plugins-are-only-the-delivery-form.md): the retirement of `extension` it
  started ("`extension` (→ `system-module`; the LLM plugins → `model`)") is completed here; the
  kind is no longer read at all.
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md): the sentence "A legacy package
  of the retired kind `extension` counts as a system module here, as it does for
  `agentEnvelope@1` (`effectiveKind`)".
  Both decisions stand otherwise.

## Context and Problem Statement

ADR-0014 retired the manifest kind `extension`: infrastructure of idaria became `system-module`,
the LLM plugins became `model`. The kernel kept the kind alive for packages already installed.
`effectiveKind` read `extension` as `system-module` in fourteen files, so a package that had
never been updated kept every right of a system module: `agentEnvelope@1`, `operatorJobs@1`,
naming an agent in `ctx.tools.invoke`, the kernel provider pool for a bundled one. A second
bridge sat in the plugin egress guard: any manifest with an `llm_provider:` block counted as a
model plugin, because the LLM plugins were of kind `extension` when the guard was written.

No built-in package and no plugin repository of the project declares `extension` any more. The
glossary of 2026-12-08 drops the word from the product, and the owner decided on 2026-12-11
that the code follows the product words as a hard cut: old names disappear, no alias, no
dual-read. What does the kernel do with a package that still declares the kind?

## Decision Drivers

- A kind decides rights. A legacy name that silently carries the rights of `system-module`
  is a second, undocumented way to hold them.
- One word per thing: the code names what the product names.
- An operator whose instance still has such a package installed must learn why it no longer
  runs and what to install instead. For an LLM plugin, "no longer runs" means no model.
- A network classification must come from the kind the kernel checked, not from a block the
  package wrote about itself.

## Considered Options

- **A — Remove the kind; refuse a package that declares it, by name, on every path**
- **B — Remove the kind and let the manifest loader reject it like any unknown kind**
- **C — Keep reading `extension` as `system-module` for installed packages**

## Decision Outcome

Chosen option: **A**.

1. **`extension` is no plugin kind.** It is in neither `PluginKind` nor `PLUGIN_KINDS`
   (`middleware/src/api/admin-v1.ts`), and `effectiveKind` no longer exists. Every check
   compares the kind directly. The manifest loader rejects a manifest that declares it, as it
   rejects every kind it does not know; no catalog entry is created and the package is never
   read as `system-module` or `model`.
2. **The refusal is named.** `middleware/src/plugins/retiredPluginKinds.ts` holds the one
   table of kinds that were kernel kinds and are gone, each with the kinds that replace it.
   It is read only to report:
   - **load:** the catalog keeps which retired kind a rejected package declared
     (`PluginCatalog.retiredKindOf`). At boot `blockRetiredAgentPlugins` records an installed
     one as `errored` with the activation code `kind_retired`; a reactivation or update ends
     in the same code. The message names the kinds to update to. Config, secrets and grants
     stay for the updated version.
   - **upload:** `422 package.retired_kind` with `params.kind`, instead of
     `package.manifest_invalid`.
   - **install:** `422 install.retired_kind` with `details.kind`, instead of
     `404 store.plugin_not_found`, for a package that still sits in the local store.
   None of these paths loads the package or starts code of it.
3. **The hub list.** A registry entry of kind `extension` is dropped like any entry of an
   unknown kind. It is no longer listed as `incompatible`.
4. **A model plugin is a plugin of kind `model`.** The egress guard's fallback "a manifest
   with an `llm_provider:` block is a model plugin" is removed
   (`middleware/src/platform/pluginEgressSource.ts`). A plugin of another kind that ships such
   a block is not exempt from the rule that only model plugins reach model endpoints, and its
   hosts are not added to the list of model endpoints. Registering the provider the block
   describes (`registerProviderFromPlugin`) is unchanged and does not depend on the kind.
5. **`agent` stays the one retired kind the kernel still reads.** Its manifest loads, the
   store lists it as legacy or `incompatible`, it has no runtime (`kind_retired`), and a
   manifest without `identity.kind` still means `agent`. Removing it is a separate decision.

### Consequences

- 🟢 **Good:** the rights of a system module are held by exactly one kind; no legacy name
  carries them.
- 🟢 **Good:** an operator sees `kind_retired` and the kind to update to in the store, not a
  plugin that vanished.
- 🟢 **Good:** the next retired kind is one row in one table, with the same three reports.
- 🔴 **Bad:** breaking for an instance that still has a version of kind `extension`
  installed. That plugin stops at the update, and with an LLM plugin the instance has no
  model until the current version is installed. `docs/upgrading.md` states the check to run
  before the update.
- 🔴 **Bad:** a non-`model` plugin with an `llm_provider:` block loses its access to model
  endpoints. No listed package is in that state; a third-party one would have to declare
  `model`.
- ⚪ **Neutral:** the string `extension` stays in the kernel once, in the retired-kind table,
  and in the tests that prove the refusal.
- ⚪ **Neutral:** `byte5ai/idaria-admin` still has the kind in its filter and its legacy
  notice; the hub's registry contract lists it. They follow in their own repositories.

## Pros and Cons of the Options

### A — Remove the kind; refuse by name

- 🟢 Hard cut and still an answer for the operator.
- 🔴 One table and one catalog record that exist only for the report.

### B — Reject like any unknown kind

- 🟢 Least code.
- 🔴 An installed package disappears from the catalog with one log line; the registry entry
  reads "not in the plugin catalog". Upload answers "manifest invalid" for a manifest that
  was valid last week.

### C — Keep the dual-read

- 🟢 No instance breaks.
- 🔴 Keeps the alias the owner decided against, and the second way to system-module rights.

## More Information

- Code: `middleware/src/plugins/retiredPluginKinds.ts`, `manifestLoader.ts`
  (`loadRetiredKindManifest`, `PluginCatalog.retiredKindOf`), `retiredAgentPlugins.ts`,
  `pluginBoundary.ts` (`retiredKindViolation`), `installService.ts`, `packageUploadService.ts`,
  `middleware/src/platform/pluginEgressSource.ts`.
- Tests: `middleware/test/pluginBoundary.test.ts` (load, upload, install),
  `retiredAgentPlugins.test.ts`, `archetypePlugins.test.ts`, `pluginEgressSource.test.ts`,
  `storeCatalogProjection.test.ts`.
- Follow-up in the same wave: the kind `system-module` is renamed in a pull request of its
  own with its own ADR; an installed package of the old name is then reported through the
  same table.
- Upgrade notes: [`docs/upgrading.md`](../upgrading.md), "the plugin kind `extension` is gone".
