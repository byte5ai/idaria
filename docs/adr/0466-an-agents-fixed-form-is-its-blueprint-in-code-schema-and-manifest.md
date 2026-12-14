# 0466 — An agent's fixed form is its blueprint in code, schema and manifest

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `archetype` for the fixed form of an agent: the manifest kind and
  block, the plugin API, the administrator API and the stored names

## Context

[ADR-0457](0457-blueprint-replaces-archetype-as-the-product-term.md) named the fixed basic form
of an agent "blueprint" and left the code name open: the manifest kind `archetype`, the manifest
block of the same name, the columns that store an agent's form and its settings, the plugin API
and the administrator routes. The owner decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
What is the form called in code, what happens to a package and a client that still say
`archetype`, and which strings must not change?

## Considered Options

- **A — Hard cut: `blueprint` everywhere, stored data migrated, the old word refused by name.**
- **B — Accept the manifest kind and block `archetype` as an alias:** lost because the kernel
  would read two spellings of one kind for as long as one old package exists.
- **C — Read the old and the new column for one release:** lost because the form of an agent is
  guarded by a database trigger; two columns mean two guards.
- **D — Derive the database role passwords of a blueprint plugin with a new label:** lost because
  every such password would change at the update.

## Decision

Chosen option: **A**.

The manifest kind is `blueprint` and the block is `blueprint:`. The table of registered
blueprints, the two columns of an agent, the trigger that keeps an agent's blueprint fixed, the
holder kind of a chat reservation, the end-of-service reason and the system notice code carry the
word, and so do the administrator routes (`/api/v1/admin/blueprints`,
`…/agents/:slug/blueprint-settings`), their fields and codes, and the plugin API (an agent
profile's `blueprint` and `blueprintSettings`, the service `blueprintProcesses:<id>`).

The old word is refused by name and never read: a package of kind `archetype` is a retired kind
(refused at upload and install, recorded as errored at start), and a manifest block, an agent
template key or a request field `archetype` is refused with the word to write instead. The
refusals cite ADR 0457, where the word was decided.

One core migration renames the table, the columns, constraints, indexes and the trigger, and
rewrites the stored values that carried the word. It runs twice without change.

Frozen, each pinned by a test:

- **The label `idaria:archetype-db:v1:`** from which the database role passwords of a blueprint
  plugin are derived. It enters a keyed hash; a new label would change every password.
- **The old relation names** stay reserved from plugin SQL next to the new ones, because applied
  migrations still create them.
- **Audit rows** written before keep their action (`agent.archetype_settings_change`); the
  migration rewrites none.
- **Applied migrations and the file names of earlier ADRs** keep the word.

The Agent Builder's "Bauplan" is a UI word of idaria Admin and names nothing in the kernel. The
personality presets are not blueprints.

## Consequences

- 🟢 **Good:** Manifest, API, schema and code use the product word; `archetype` in the kernel is
  only the frozen label, a reserved relation name or a refusal.
- 🔴 **Bad:** Breaking for idaria Admin and for every blueprint plugin: the moderator plugin
  must ship a manifest of kind `blueprint` before this kernel loads it.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel put back by
  the self-updater finds neither the table nor the columns; the way back is the database backup
  taken before the update.
- 🔴 **Bad (accepted residual):** The refusals name ADR 0457 (the product word), not this
  record; a reader follows the link there.
- 🔴 **Bad:** The audit log holds two spellings of one action.

## Rules

The rules that implement this decision: [AGT-155](../areas/agent-model-workforce.md#agt-155),
[PLG-132](../areas/plugin-platform.md#plg-132), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
