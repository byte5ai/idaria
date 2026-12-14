# 0425 — Plugin data outlives the uninstall; deleting it is a separate, previewed and audited administrator action

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decisions on issues #2574 (option B) and #2650 (the install job asks)
- **Replaces:** the manifest field `lifecycle.uninstall_policy`, which nothing evaluated

## Context

The manifest's uninstall policy was read by no code. The uninstall kept the plugin's tables,
schema, roles, memory and kernel rows; a reinstall silently attached them, and nothing could erase
what a removed plugin left.

What happens to plugin data at the uninstall, how is it deleted, and where is a reinstall asked?

## Considered Options

- **A — Honour a policy inside the uninstall:** lost because it ties irreversible deletion to a
  troubleshooting and reinstall step, and lets the author set the default for the administrator's data.
- **B — The uninstall keeps the data; deleting it is a separate, previewed, audited action.**
- **C — Drop the field, document that data stays:** lost because personal data stays with no tool
  to erase it and reinstalls still attach it silently.

Where the reinstall asks:

- **R1 — Only at the first SQL grant** (first form): lost because memory, kernel
  rows and files were adopted unasked, and plugins without a SQL grant were never asked.
- **R2 — At the first grant after the install:** lost: the plugin already sees the data, the
  purge refuses an installed plugin, and a plugin needing no grant is never asked.
- **R3 — A note on the install job:** lost: a note asks nothing and leaves no audit row.
- **R4 — The install job asks; the SQL grant still asks for SQL data.**

## Decision

Chosen: **B** and **R4**: the uninstall stays reversible, the administrator decides, and every administrator
install passes the install job while the purge can still run.

Uninstalling keeps the data. An administrator deletes a removed plugin's data separately: the kernel
attributes it by evidence from the plugin's package (never by name alone), previews it, takes the
typed plugin id, deletes exactly what was previewed and audits it with the administrator's name; no
audit store, no purge. Before an install adopts kept memory, kernel rows or files, it asks: adopt,
or delete first; the first SQL grant asks about database data. Adoptions are audited.

## Consequences

- 🟢 **Good:** A reinstall brings the data back, after asking; a purge deletes what was previewed.
- 🔴 **Bad (accepted residual):** Data stays until an administrator deletes it; one who only uninstalls
  keeps personal data unnoticed. A bundled plugin on the dated SQL ramp adopts its old rows unasked
  (no grant step), and a contested relation's rows can attach unasked (it raises no question).
- 🔴 **Bad (accepted residual):** The purge does not reach knowledge-graph entities and facts the
  plugin wrote, nor does the reinstall question. Memory and object-store files go after the SQL
  commit; a failure leaves them partly in place, the file keys then only in the audit entry.
- 🔴 **Bad (accepted residual):** Attribution needs the package and the plugin's ledger in the
  database; without them tables outside the prefix are not found, and a runtime-created table
  outside the prefix stays invisible unless declared
  ([ADR-0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md)). A
  contested relation needs manual database work; an installed plugin with migrations the scanner
  cannot read makes every name outside a prefix contested. Including an unattributed or
  outside-prefix relation rests on the administrator's judgement: a wrong include deletes another
  plugin's table, an installed one's too.
- 🔴 **Bad (accepted residual):** Without Postgres plugin memory cannot be purged here; without
  `CREATEROLE` a blueprint plugin's data cannot be purged, and after its purge its agents remain
  disabled without process data. An author can no longer ask for the data to go with the plugin.
- 🔴 **Bad (accepted residual):** A plugin with owned kernel tables and a SQL grant is asked twice.
  Kept data can change between install check and activation (the configure re-check narrows the
  gap to one request). A memory store not yet published reads as "no memory"; an unreadable store
  blocks the install.

## Rules

The rules that implement this decision: [PLG-98](../areas/plugin-platform-data.md#plg-98),
[PLG-99](../areas/plugin-platform-data.md#plg-99), [PLG-100](../areas/plugin-platform-data.md#plg-100),
[PLG-101](../areas/plugin-platform-data.md#plg-101), [PLG-102](../areas/plugin-platform-data.md#plg-102),
[PLG-103](../areas/plugin-platform-data.md#plg-103), [PLG-104](../areas/plugin-platform-data.md#plg-104),
[PLG-105](../areas/plugin-platform-data.md#plg-105), [PLG-106](../areas/plugin-platform-data.md#plg-106),
[PLG-107](../areas/plugin-platform-data.md#plg-107), [MEM-9](../areas/memory.md#mem-9),
[WUI-19](../areas/web-ui-plugins.md#wui-19).

## Changes
