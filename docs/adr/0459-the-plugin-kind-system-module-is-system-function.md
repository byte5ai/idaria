# 0459 — The plugin kind `system-module` is `system-function`; a package that still declares the old kind is refused by name

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the manifest kind `system-module` that
  [ADR-0014](0014-plugins-are-only-the-delivery-form.md) introduced; the open point of
  [ADR-0465](0465-system-function-replaces-system-module-as-the-product-term.md)

## Context

The product calls idaria's own infrastructure a system function (ADR-0465); manifests, API
answers, error codes and logs still said `system-module`. The owner decided on 2026-12-11 that
the code follows the product words as a hard cut: an old name disappears, with no alias and no
dual read. A kind decides rights, so a second accepted spelling would be a second way to hold
the rights of a system function. No version of a plugin can declare a kind that both the old and
the new kernel know.

What is the kind called, and what happens to a package that still declares the old name?

## Considered Options

- **A — Rename everywhere; the old name is a removed kind.**
- **B — Rewrite the old kind when an installed manifest is loaded:** no gap at the update, but
  lost because it is the dual read the owner decided against, and the manifest on disk would say
  one thing and the catalog another.
- **C — Keep the manifest value:** nothing breaks, but lost because product and code keep two
  words for one thing.

## Decision

Chosen option: **A**, because it leaves one word and reuses the mechanics that already exist for
a removed kind ([ADR-0458](0458-the-plugin-kind-extension-is-gone.md)).

The kind is `system-function`. The four codes that carried the old word carry the new one, among
them the confirmation an install of a system function needs. `system-module` is one more row in
the kernel's table of removed kinds: a package that declares it is never loaded and never read as
another kind; an installed one is shown as failed with `kind_retired` and the kind to update to,
upload and install refuse by name, the package blocks its id, and installing a version of the
current kind lifts the block without a restart. Nothing stored carries the name, so there is no
migration. The plugin API exports no symbol with the word.

## Consequences

- 🟢 **Good:** One word in product, manifest, API, codes and logs.
- 🟢 **Good:** No new mechanism: a renamed kind is handled as a removed one.
- 🔴 **Bad (accepted residual):** The update gap. System functions delivered as plugins (the dev
  platform, the canvas of the web chat) stop at the kernel update until their current version is
  installed from the store. The upgrade notes say so.
- 🔴 **Bad (accepted residual):** If the kernel image is rolled back, a plugin already updated to
  the new kind is unknown to the older kernel until its previous version is installed again.
- 🔴 **Bad:** Breaking for every client that matches the kind or one of the four codes. The
  idaria Admin must ship in the same release; the plugin source, the starter and the plugin
  repositories follow.

## Rules

The rules that implement this decision: [PLG-131](../areas/plugin-platform.md#plg-131),
[PLG-8](../areas/plugin-platform.md#plg-8), [PLG-55](../areas/plugin-platform-tools.md#plg-55),
[DOC-30](../areas/product-docs.md#doc-30).

## Changes
