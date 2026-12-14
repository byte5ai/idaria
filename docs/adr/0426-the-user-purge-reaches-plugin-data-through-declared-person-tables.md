# 0426 — The user purge reaches plugin data: plugins declare their tables and person keys, the kernel stores the declaration and executes it

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5); idaria maintainers
- **Replaces:** a user purge that stopped at plugin data

## Context

The user purge erased one person everywhere except in plugin data: plugin tables, plugin-owned
kernel tables and their files, blueprint schemas, plugin memory. Plugins store the person in many
forms (principals, user ids, AAD object ids inside JSON, e-mails); only the author knows the columns. Plugin data
outlives the uninstall ([ADR-0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md)),
where no plugin code runs.

How does a user purge erase one person in data only the plugin understands, also once it is
uninstalled?

## Considered Options

- **A — Declaration in the manifest, executed by the kernel.**
- **B — A plugin hook that deletes its own data:** lost: it does not run for an
  uninstalled or inactive plugin, the kernel cannot preview or roll back what it does, and every
  plugin re-implements identity matching.
- **C — Both:** lost for now: two paths to test and explain; the hook's result is outside the
  transaction.
- **D — No contract:** lost: an erasure request would mean deleting a plugin's whole data,
  for everyone, or nothing.

## Decision

Chosen: **A**, because a declaration works for an uninstalled plugin, gives preview and
delete the same selection, and keeps the transaction and the audit row in the kernel.

A plugin with database access lists every table it owns in its manifest (`sql.tables`, also
tables without person data), with person key columns and an action: `delete`, or `anonymize` for group
data that must lose the person but stay. Per-person memory files are listed in
`permissions.memory.person_paths`. The kernel declares its own plugin-owned tables. Declarations
are stored at activation and survive the uninstall until the plugin's data is purged; they also
count as attribution evidence for ADR-0425. The purge matches every identity form the kernel knows
for the person, runs the plugin layer first in one transaction under the plugin locks, and names in
the preview and audit row every plugin and table it cannot reach. Free text is never searched.

## Consequences

- 🟢 **Good:** One purge reaches plugin data of installed and removed plugins with one selection
  for preview, delete and audit; group data keeps its shape.
- 🔴 **Bad (accepted residual):** A declaration is the author's statement: a wrong or missing
  column leaves data the preview reports as reached. Until a Hub plugin declares, the purge warns for it.
  A table whose `set` a column or unique index cannot take is skipped and reported.
- 🔴 **Bad (accepted residual):** Free text naming the person in other people's rows stays.
  Identifiers that are no idaria identity are not matched, and a file holding several people or under a per-agent tree is
  unreachable.
- 🔴 **Bad (accepted residual):** No per-row conditions: the kernel's declaration deletes a Teams
  conversation reference that names the person, also of a group chat; the bot relearns it on its next activity.
- 🔴 **Bad (accepted residual):** A running plugin is not told and can write the person back from
  process memory; shared memory files and external systems are out of reach. A notification hook
  needs its own decision.
- 🔴 **Bad (accepted residual):** A manifest can declare an outside-prefix table that is not its
  own, and the purge then deletes the person's rows there under the kernel's role. Bounded to
  plugins with database access, which already reach such tables
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md));
  kernel relations and evidenced names are excluded.
- 🔴 **Bad (accepted residual):** Every stored declaration claims its table for ADR-0425's purge, so
  a plugin can make another plugin's outside-prefix table contested; it then stays (fails closed).
- 🔴 **Bad (accepted residual):** The plugin layer is the one path holding several plugins' locks.
  Two plugins sharing a ledger name can meet another path in opposite order; the lock timeout
  ends it with `plugin_data_busy` and nothing deleted.

## Rules

The rules that implement this decision: [PLG-108](../areas/plugin-platform-purge.md#plg-108),
[PLG-109](../areas/plugin-platform-purge.md#plg-109), [PLG-110](../areas/plugin-platform-purge.md#plg-110),
[PLG-111](../areas/plugin-platform-purge.md#plg-111), [PLG-112](../areas/plugin-platform-purge.md#plg-112),
[PLG-113](../areas/plugin-platform-purge.md#plg-113), [PLG-114](../areas/plugin-platform-purge.md#plg-114),
[PLG-115](../areas/plugin-platform-purge.md#plg-115), [PLG-116](../areas/plugin-platform-purge.md#plg-116),
[MEM-26](../areas/memory-purge.md#mem-26), [MEM-39](../areas/memory-recall.md#mem-39),
[WUI-19](../areas/web-ui-plugins.md#wui-19).

## Changes

- 2026-12-14, #3032 (#2813): person paths reach top-level trees only; no bundled plugin declares any.
