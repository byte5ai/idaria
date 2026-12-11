# 0459 — The plugin kind `system-module` is `system-function`; a package of the old name is refused by name

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, the naming of one kind in
  [ADR-0014](0014-plugins-are-only-the-delivery-form.md) ("Infrastructure | `system-module`").
  What the kind is and what it may do stands. The records that use the old word in their text
  keep it and are read with the new name:
  [ADR-0017](0017-model-gateway-and-execution-contexts.md),
  [ADR-0063](0063-dev-platform-is-an-external-plugin-core-keeps-only-generic-extension-points.md),
  [ADR-0165](0165-model-gateway-is-an-admission-check-per-adapter.md),
  [ADR-0215](0215-system-modules-use-the-kernel-provider-pool.md),
  [ADR-0288](0288-satellites-are-outbound-only-capability-bridges-agents-stay-on-the-hub.md),
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0413](0413-a-system-module-brings-no-model-facing-tools.md) and
  [ADR-0458](0458-the-plugin-kind-extension-is-gone.md), whose successor kind of `extension`
  now reads `system-function`.
- **Builds on:** ADR 0454 ("System function" replaces "system module" as the product term,
  pull request #2977), which left open whether the manifest kind follows, and
  [ADR-0458](0458-the-plugin-kind-extension-is-gone.md), whose retired-kind table this
  decision reuses.

## Context and Problem Statement

The glossary of 2026-12-08 calls infrastructure of idaria itself a **system function**
(German "Systemfunktion"); ADR 0454 made that the product term. The manifest kind, the
identifiers, four error codes and the logs still said `system-module`. The owner decided on
2026-12-11 that the code follows the product words as a hard cut: the old name disappears
from identifiers, manifest values, HTTP values, error codes, logs, tests and docs, with no
alias and no dual-read.

The kind is not stored in the database. It is read from `identity.kind` of each package's
`manifest.yaml` (built-in, uploaded, installed) and from the hub's registry index. Nine
packages built into the kernel declare it, and so do two plugins that are installed from the
hub: the Dev Platform and the UI orchestrator. What does the kernel do with an installed
package that still declares `system-module`?

## Decision Drivers

- One word per thing: the code names what the product names.
- The kind decides rights (`agentEnvelope@1`, `operatorJobs@1`, `modelPassthrough@1`, naming
  an agent in `ctx.tools.invoke`, the kernel provider pool for a built-in one). A second
  spelling that carries them is the alias ADR-0458 just removed for `extension`.
- An operator whose instance has such a plugin installed must see why it no longer runs and
  what to install, and get it running again without a restart.
- The mechanics for a kind that is gone exist since ADR-0458; a second mechanism for a rename
  would be a second thing to keep correct.

## Considered Options

- **A — Rename everywhere; `system-module` becomes a row in the retired-kind table**
- **B — Rename, and rewrite `system-module` to `system-function` when an installed manifest is loaded**
- **C — Rename the prose and identifiers, keep the manifest value `system-module`**

## Decision Outcome

Chosen option: **A**.

1. **The kind is `system-function`.** `PluginKind` and `PLUGIN_KINDS`
   (`middleware/src/api/admin-v1.ts`), every comparison and the nine built-in manifests say
   so. The manifest loader and the registry client know no `system-module`.
2. **Identifiers, files and texts follow.** `platform/systemFunctionTools.ts`
   (`systemFunctionToolNotice`, `createSystemFunctionToolWarner`, `warnSystemFunctionTool`),
   `systemFunctionOnlyService`, `ToolInvokeRequest.callerIsSystemFunction`, the refusal reason
   `system_function_names_no_agent`, the log lines and the refusal texts.
3. **Four codes change value.**

   | Before | Now |
   |---|---|
   | `install.system_module_confirmation_required` (HTTP 409) | `install.system_function_confirmation_required` |
   | `becomes_system_module` (`details.reasons[]` of the update confirmation) | `becomes_system_function` |
   | `agent_envelope.not_system_module` | `agent_envelope.not_system_function` |
   | `model_passthrough.not_system_module` | `model_passthrough.not_system_function` |

   No route path and no request field carries the name; `confirm_archetype` is unchanged.
4. **`system-module` is a retired kind.** It is one more row in
   `middleware/src/plugins/retiredPluginKinds.ts`, with `system-function` as its successor,
   and gets exactly the mechanics of ADR-0458, points 2 to 5: an installed package is
   recorded `errored` with `kind_retired` and a message that names `system-function`; an
   upload answers `422 package.retired_kind`, an install `422 install.retired_kind`; the
   package blocks its id; the store lists it with `retired_kind: "system-module"`; installing
   a version that declares `system-function` lifts the block and starts the plugin in the same
   request, with config, secrets and the grants both versions declare. The kernel never reads
   the old kind as the new one and never rewrites a manifest. The upload refusal names the
   decision that retired the kind (this ADR for `system-module`, ADR-0458 for `extension`).
5. **The hub list.** A registry entry of kind `system-module` is dropped like any entry of an
   unknown kind. The hub's registry contract follows in its own repository.
6. **plugin-api.** No exported symbol, type member or manifest type carries the name; only
   doc comments change, and the API snapshot is unchanged. This decision does not bump the
   package; the glossary pull request releases `@idaria/plugin-api` 2.0.0 for another rename,
   and its changelog entry names this one.
7. **Nothing stored is migrated, because nothing is stored.** No table, column, constraint,
   stored value, JSON key, principal, environment variable or config key carries the name.
   Audit rows do not contain it. There is no migration.

### Consequences

- 🟢 **Good:** one word in product, manifest, code, codes and logs.
- 🟢 **Good:** no new mechanism. A renamed kind is handled as a retired one, by the table and
  the tests ADR-0458 introduced (`retiredKindPackage.test.ts` runs every case for both rows).
- 🔴 **Bad, accepted residual risk — the update gap.** The kernel before this decision only
  knows `system-module`, the kernel after it only `system-function`. No version of the Dev
  Platform or the UI orchestrator runs on both. After the kernel update these plugins are
  stopped (`kind_retired`) until their current version is installed; the canvas of the web
  chat is down in between. The operator repairs it from the store without a restart.
  Rewriting on load (option B) would close the gap and was decided against.
- 🔴 **Bad, accepted residual risk — rollback.** If the self-updater rolls the kernel image
  back, a plugin already updated to `system-function` is an unknown kind for the older kernel
  and does not load until its previous version is installed again. No schema is involved, so
  the older kernel itself starts.
- 🔴 **Bad:** breaking for every client that matches the four codes or the kind value. The
  Operator UI matches `install.system_module_confirmation_required`, `becomes_system_module`
  and the kind; it must ship in the same release, or installing a system function fails
  without its confirmation dialog. The hub, `idaria-dev-platform`, `idaria-ui-support`,
  `idaria-plugin-starter` and `idaria-website` follow in their repositories.
- 🔴 **Bad:** a third-party package that declares `system-module` is refused until its author
  changes one line.
- ⚪ **Neutral:** the string `system-module` stays in the kernel once, in the retired-kind
  table, and in the tests that prove the refusal. `test/systemFunctionVocabularyGuard.test.ts`
  fails when it appears anywhere else in `middleware/src`, `middleware/packages` or
  `middleware/test`.
- ⚪ **Neutral:** history keeps the old word: accepted ADRs (two carry it in their file name),
  `docs/CHANGELOG.md`, the journal, earlier changelog fragments, the upgrade notes of released
  versions and `specs/`. `docs/terminology.md` is updated by the glossary pull request.

## Pros and Cons of the Options

### A — Rename everywhere; the old name is a retired kind

- 🟢 Hard cut, and the operator still gets a named report and a repair without a restart.
- 🟢 Reuses one table and its tests.
- 🔴 The update gap above.

### B — Rewrite the old kind when an installed manifest is loaded

- 🟢 No downtime of the web chat's canvas at the update.
- 🔴 It is the dual-read the owner decided against: for as long as it exists, `system-module`
  carries the rights of a system function, and somebody has to remove it again.
- 🔴 A manifest on disk would say one thing and the catalog another.

### C — Keep the manifest value

- 🟢 No package and no client breaks.
- 🔴 The product says "system function" and every manifest, API response and code says
  `system-module`: the two vocabularies the glossary work is there to end.

## More Information

- Code: `middleware/src/api/admin-v1.ts` (`PluginKind`, `PLUGIN_KINDS`,
  `installNeedsConfirmation`), `middleware/src/plugins/retiredPluginKinds.ts`,
  `pluginRuntimeOf.ts`, `installService.ts`, `archetypeUpdateConfirmation.ts`,
  `middleware/src/platform/systemFunctionTools.ts`, `modelPassthrough.ts`,
  `agentEnvelopeService.ts`, `toolInvokeGrant.ts`, `toolInvokeGate.ts`,
  `pluginServiceGrants.ts`, and the `manifest.yaml` of the nine built-in system functions.
- Tests: `middleware/test/systemFunctionTools.test.ts`, `retiredKindPackage.test.ts` (never
  activates, the store, the repair without a restart, for `extension` and `system-module`),
  `pluginBoundary.test.ts` (upload), `retiredAgentPlugins.test.ts` (boot),
  `archetypePlugins.test.ts` (manifest loader), `systemFunctionVocabularyGuard.test.ts`.
- Other repositories that must follow: `byte5ai/idaria-admin` (kind value, the store filter
  value, `install.system_function_confirmation_required`, `becomes_system_function`, the
  message keys), `idaria-hub` (`lib/registry-v1.ts`), `idaria-dev-platform` and
  `idaria-ui-support` (manifest kind), `idaria-plugin-starter`, `idaria-website`.
- Upgrade notes: [`docs/upgrading.md`](../upgrading.md), "the plugin kind `system-module` is
  now `system-function`".
