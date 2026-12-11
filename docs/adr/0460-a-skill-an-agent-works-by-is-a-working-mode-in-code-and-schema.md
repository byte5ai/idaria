# 0460 — A skill an agent works by is a working mode in code, schema and API

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "persona skill" for a working mode (table, routes, graph edge,
  blueprint omission)

## Context

Per turn an agent may pick one of its skills as a working mode; its text is placed beneath the
agent's identity. The product and the turn pipeline already said "working mode", while the
storage, the administrator API, the graph edge and the blueprint manifest said "persona skill".
A working mode never replaces who answers, and a name with "persona" in it says the opposite.
The owner decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut,
with no alias and no dual read.

Which names change, and what happens to what is stored or still sent?

## Considered Options

- **A — Rename everything, stored names included; refuse the old manifest value by name.**
- **B — Rename the code, keep the table and the routes:** lost because the outward contract keeps
  the wrong word, and a comment has to explain it forever.
- **C — Rename and accept the old names as aliases for a release:** lost because a second
  accepted spelling is a second contract to test and to remove.

## Decision

Chosen option: **A**.

The link between an agent and its working modes is stored, served and audited as a working mode:
the table, the two administrator routes, the field and the edge of the agent graph, the value a
blueprint lists when it omits working modes, and the audit action. The old routes answer 404 like
any unknown path. A migration renames the table; rows are unchanged.

A manifest that still uses the old value is not read under an alias and not rewritten. It is
refused with a message that names the new value, at every door: upload and install answer with a
code of their own, and an installed plugin is shown as failed at the next start until a corrected
version is uploaded, which starts it without a restart. The same holds for the manifest words of
[ADR-0461](0461-how-an-agent-speaks-is-its-personality-in-code-and-schema.md) and
[ADR-0462](0462-the-code-says-helper.md).

Audit rows written before keep the old action.

## Consequences

- 🟢 **Good:** Table, route, edge, omission and type say what the product says.
- 🟢 **Good:** A plugin author learns from the refusal what to change.
- 🔴 **Bad:** Breaking for every client of the routes and the graph answer; the Operator UI
  switches in the same release.
- 🔴 **Bad:** An installed blueprint plugin whose manifest names the old value no longer loads;
  its blueprint is then not registered and its agents do not run. The upgrade notes state the
  check.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel put back by
  the self-updater fails on every configuration load; the fix is forward.
- 🔴 **Bad (accepted residual):** A package refused for an old manifest word has no record in the
  store; until it is replaced, the kernel log is where an administrator finds it.
- 🔴 **Bad:** The audit log holds two spellings of one action.

## Rules

The rules that implement this decision: [AGT-152](../areas/agent-model-workforce.md#agt-152),
[PLG-132](../areas/plugin-platform.md#plg-132), [DOC-30](../areas/product-docs.md#doc-30).

## Changes
