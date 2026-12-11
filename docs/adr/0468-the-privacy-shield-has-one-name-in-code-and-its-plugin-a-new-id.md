# 0468 — The Privacy Shield has one name in code, its plugin a new id, and the mode is `shielded`

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "privacy guard" (package, plugin id, service, error codes) and the
  privacy mode value `guarded` with the clamp `force_guarded` of
  [ADR-0092](0092-privacy-postures-bypass-and-org-clamp.md)

## Context

The product says Privacy Shield; the code said "privacy guard" for the package, the plugin id and
the service, and `guarded` for the default privacy mode of a plugin and for the instance-wide
clamp. The owner decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
Plugin ids were to stay in this wave, because they key stored data. The Privacy Shield is a
safety function: its deny-list, the fields an administrator cleared and the clamp decide what a
model sees.
Does the plugin id follow, and how does an instance keep its protection across the update?

## Considered Options

- **A — New plugin id; the stored state is moved by the kernel before any plugin starts; the
  old environment variable stops the start.**
- **B — Keep the plugin id, rename only identifiers:** lost by owner decision; a safety function
  should be found under the product's name in the store, the logs and the grants.
- **C — New id, and let the plugin be seeded fresh:** lost because a fresh install has an empty
  deny-list and no cleared fields: the instance would come up with less protection and say
  nothing.
- **D — Read `IDARIA_PRIVACY_FORCE_GUARDED` as an alias, or ignore it:** lost; ignoring it drops
  the clamp without a word.

## Decision

Chosen option: **A**.

The plugin is `@idaria/plugin-privacy-shield`; the service, the error codes
(`install.privacy_shield_required`, `privacy_shield_not_installed`) and the plugin API follow.
The mode a plugin runs in by default is `shielded`, the clamp is `force_shielded`, set by
`IDARIA_PRIVACY_FORCE_SHIELDED`. The bypass and the clamp of ADR-0092 are unchanged in meaning.

The stored state follows the id in two steps. Before the installed plugins are read, the kernel
moves the plugin's record in `installed.json`, its uninstall mark and its vault scope to the new
id, and rewrites the stored mode value of every plugin. A core migration moves the id in every
table that holds it (bindings, grants, audited callers) and the mode value in per-agent plugin
configuration. Both steps change nothing on a second run. A test starts an instance with
old-shaped state and finds the same deny-list, cleared fields and mask switch.

Refused by name: the old environment variable, when set, stops the kernel at start with the name
of the new one; a write of the mode `guarded` is refused with the value to send.

Frozen or untouched:

- **Privacy evidence already written** is hash-chained and signed; its rows and keys are never
  rewritten (the stored record keeps the code name `receipt`).
- **Audit rows and signed profile snapshots** keep the former plugin id.
- **Other guards keep their names:** the identity guard, the quality guard, the loop guard and
  the guard of outbound URLs are not the Privacy Shield.

## Consequences

- 🟢 **Good:** One name for the safety function in store, grants, logs and code; an instance
  keeps its deny-list, cleared fields and clamp across the update.
- 🔴 **Bad:** Breaking for idaria Admin (mode value, posture field, plugin id, error codes) and
  for any plugin that requires the shield by its former id or implements the privacy service.
- 🔴 **Bad (accepted residual):** No rollback across the update. An older kernel looks the
  shield up under the former id and finds neither binding nor grant: agents would run without it.
  The way back is the backup of database and data directory.
- 🔴 **Bad (accepted residual):** A signed profile snapshot or an exported bundle that lists the
  former id installs nothing for that entry; plugin scratch directories keyed by the former id
  are not moved.

## Rules

The rules that implement this decision: [PRV-37](../areas/privacy-shield.md#prv-37),
[PLG-135](../areas/plugin-platform-data.md#plg-135), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
