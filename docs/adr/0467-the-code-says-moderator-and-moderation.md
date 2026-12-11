# 0467 — The code says moderator and moderation; the moderator plugin keeps its id

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code names `facilitator` (blueprint id, agent kind) and `facilitation` (the
  process) in the kernel, the plugin API and the stored data

## Context

[ADR-0456](0456-moderator-replaces-facilitator-in-product-texts.md) named the agent "moderator"
and its process "moderation" and left the code names open, because the blueprint id is stored
with every such agent and declared in the plugin's manifest. The owner decided on 2026-12-11 that
the code follows ([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md))
as a hard cut. The execution purpose `moderation` already existed with a narrower meaning: one of
the purposes an execution scope is issued for.
What are the blueprint id and the process called, does the plugin id follow, and what happens to
the neutrality contract stored in every moderator's prompt?

## Considered Options

- **A — Hard cut: blueprint id `moderator`, process `moderation`; the plugin keeps its id.**
- **B — Rename the plugin id too:** lost because the id keys the installed-plugin record, the
  plugin's database schema and roles, its configuration and its grants in every instance.
- **C — Keep `facilitator` as an alias of the blueprint id:** lost because every comparison in
  routing and in the omission checks would need both.
- **D — Rewrite text an administrator wrote:** lost; instructions that say "facilitator" are the
  administrator's words.

## Decision

Chosen option: **A**.

The blueprint id and the agent kind are `moderator`. The process is a moderation: the engine
capability (`moderationEngine@1`), the follow-up service, the trigger context kind, the
decoration of a poll, the scope prefix of a session and the error codes say so. "A moderation" is
the whole process; `moderation` as an execution purpose stays one of its purposes and is
unchanged.

A manifest, an agent template or a request that still names the blueprint `facilitator` is
refused by name; the kernel never reads the old id as the new one. The refusals cite ADR 0456.

One core migration renames the registered blueprint and every agent and tombstone of it, the
trigger that keeps a moderator from being a default agent, and the trigger context kind with its
check. It replaces the three sentences of the neutrality contract in every stored prompt, so no
agent carries the old and the new contract side by side.

Frozen, each pinned by a test:

- **The plugin id `@idaria/agent-facilitator`**, and with it the plugin's database schema, its
  roles, its configuration, its grants and its entry in the list of minimum startable versions.
- **The audit action `conductor.facilitation_terminate`** of the removed Conductor lens: a known
  action of rows already written.
- **The function names of applied migrations** stay reserved from plugin SQL.
- **The spec directory** of the moderator and applied migrations keep the word.

Not renamed because they are other things: the role nouns the Privacy Shield recognises in user
text, and the patterns that check an administrator's working-mode text for a replaced identity
(an administrator may still write "facilitator").

## Consequences

- 🟢 **Good:** Blueprint, agent kind, process and error codes use the words the product uses.
- 🔴 **Bad:** Breaking for idaria Admin, the moderator plugin (blueprint id, service names,
  plugin API symbols) and channel plugins that render the poll decoration.
- 🔴 **Bad (accepted residual):** The plugin id, its repository and its database schema keep the
  old word for good; renaming them is a migration of every instance's stored plugin state.
- 🔴 **Bad (accepted residual):** No rollback across the migration; an older kernel knows no
  blueprint `moderator`, and the way back is the database backup.
- 🔴 **Bad:** "Moderation" is both the process and one execution purpose; the area spec states
  which is meant.

## Rules

The rules that implement this decision: [FAC-28](../areas/facilitators.md#fac-28),
[PLG-132](../areas/plugin-platform.md#plg-132), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
