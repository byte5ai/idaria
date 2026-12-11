# 0461 — How an agent speaks is its personality in code, schema and API; a plugin has no identity

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "persona" for an agent's personality, for what a plugin must not
  declare, and for how an agent appears in a place

## Context

The code used "persona" for three things: the settings that say how an agent speaks (axes, a
template, notes), what a plugin must not have (a voice of its own), and how an agent appears in a
place ("web persona"). The glossary names the first **personality** and has no word "persona"; it
says of a plugin that it is never an actor. "Persona" also suggested a second character an agent
can switch to. The owner decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut,
with no alias and no dual read.

What are the three things called, and what happens to stored data and to clients that still send
the old name?

## Considered Options

- **A — "Personality" for the agent's settings, "identity" for what a plugin lacks and for how an
  agent appears; stored names renamed; old inputs refused by name.**
- **B — Rename identifiers only, keep the column, the HTTP fields and the prompt section:** lost
  because the administrator API keeps the wrong word.
- **C — "Personality" for all three meanings:** lost because a plugin lacks more than a way of
  speaking, and an agent's appearance in a place is its identity.

## Decision

Chosen option: **A**.

An agent's personality is stored, served and compiled under that name: the column, the fields of
the identity route, of agent templates and of the workforce plan, and the section of the system
prompt. Verbosity and quality stay separate fields; "character" stays the word for personality and
quality together.

A client that still sends the old field is refused by name and nothing is stored, because the
identity is replaced as a whole and an unknown field would be dropped without a word. A plugin's
agent template that still carries the old key is refused by name at upload, install and start
([ADR-0460](0460-a-skill-an-agent-works-by-is-a-working-mode-in-code-and-schema.md)).

A plugin has no identity: the refusal of a manifest that declares one says so. The old word stays
in the lists of what a third party may still send, next to the new one, because that is what an
old package declares.

Every agent's compiled system prompt changes once, at the first start after the update. Audit
rows written before keep the old action.

## Consequences

- 🟢 **Good:** Editor, API, column and prompt use the administrator's word, and "a plugin has no
  identity" reads as the rule it is.
- 🔴 **Bad:** Breaking for every client of the identity, template and workforce routes. Behind an
  old idaria Admin the kernel refuses every identity save; the UI switches in the same release.
- 🔴 **Bad:** An installed plugin whose agent templates carry the old key no longer loads until
  its manifest is corrected.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel put back by
  the self-updater fails on every identity read; the fix is forward.
- 🔴 **Bad:** A workforce plan drafted before the update is rejected and has to be asked for
  again; each agent's prompt cache misses once.

## Rules

The rules that implement this decision: [AGT-153](../areas/agent-model-workforce.md#agt-153),
[AGT-50](../areas/agent-model.md#agt-50), [PLG-9](../areas/plugin-platform.md#plg-9),
[PLG-132](../areas/plugin-platform.md#plg-132), [DOC-30](../areas/product-docs.md#doc-30).

## Changes
