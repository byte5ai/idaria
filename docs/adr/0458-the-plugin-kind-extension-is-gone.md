# 0458 — The plugin kind `extension` is gone; a package that still declares it is refused by name

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** reading an installed package of kind `extension` as `system-module`, the bridge
  left when [ADR-0014](0014-plugins-are-only-the-delivery-form.md) retired the kind

## Context

ADR-0014 retired the manifest kind `extension`: infrastructure of idaria became `system-module`,
the model plugins became `model`. The kernel kept the kind alive for packages already installed
and read it as `system-module` (today `system-function`,
[ADR-0459](0459-the-plugin-kind-system-module-is-system-function.md)), so a package that had never been updated kept every right of a
system function delivered as a plugin. A second bridge sat in the network rules for plugins: any
manifest that described a model provider counted as a model plugin.

No package of the project declares the kind any more. The glossary drops the word
([ADR-0465](0465-system-function-replaces-system-module-as-the-product-term.md)), and the owner
decided on 2026-12-11 that the code follows the product words as a hard cut: no alias, no
dual-read. A kind decides rights, so a legacy name that carries another kind's rights is a
second, undocumented way to hold them. An administrator whose instance still has such a package
must learn why it no longer runs and what to install instead.

What does the kernel do with a package that still declares the kind?

## Considered Options

- **A — Remove the kind; refuse a package that declares it, by name, on every path.**
- **B — Remove the kind and reject it like any unknown kind:** least code, but lost because an
  installed package disappears from the store with one log line.
- **C — Keep reading `extension` as `system-module` for installed packages:** no instance breaks,
  but lost because it keeps the alias and the second way to the rights of a system function.

## Decision

Chosen option: **A**: a hard cut that still gives the administrator an answer.

`extension` is no plugin kind. No check reads it as another kind, and a package that declares it
is never loaded or started. The kernel keeps one table of removed kinds, each with the kinds that
replace it, and reads it only to report: an installed package is
shown as failed with `kind_retired` and the kinds to update to, and upload and install refuse
with a code of their own that names the kind.

While such a package exists under an id, nothing of that id runs, also when a built-in package
has the same id; otherwise the built-in manifest would start the retired package's code with the
built-in rights. The store still lists the package, with the retired kind as a fact of its own,
never as its kind. Installing a version of a current kind over it is an ordinary update: it lifts
the block and starts the plugin without a restart; configuration, secrets and the grants both
versions declare stay. A plugin that was inactive stays inactive.

A model plugin is a plugin of kind `model`; describing a model provider in a manifest of another
kind no longer makes it one. `agent` stays the one retired kind the kernel still reads; removing
it is a separate decision.

## Consequences

- 🟢 **Good:** The rights of a system function are held by exactly one kind.
- 🟢 **Good:** An administrator sees the reason and the kind to update to in the store, not a
  plugin that vanished. The next retired kind is one row in one table.
- 🔴 **Bad (accepted residual):** Breaking for an instance that still has a version of kind
  `extension` installed. That plugin stops at the update; with a model plugin the instance has no
  model until the current version is installed. The upgrade notes state the check to run first.
- 🔴 **Bad (accepted residual):** A built-in plugin whose id a retired uploaded package sits on
  does not run until that package is removed, and comes back without the configuration, secrets
  and grants stored under the id.
- 🔴 **Bad:** A plugin of another kind that describes a model provider loses its access to model
  endpoints; no listed package does.

## Rules

The rules that implement this decision: [PLG-125](../areas/plugin-platform.md#plg-125),
[PLG-126](../areas/plugin-platform.md#plg-126), [PLG-127](../areas/plugin-platform.md#plg-127),
[PLG-128](../areas/plugin-platform.md#plg-128), [PLG-129](../areas/plugin-platform.md#plg-129),
[PLG-130](../areas/plugin-platform.md#plg-130).

## Changes
