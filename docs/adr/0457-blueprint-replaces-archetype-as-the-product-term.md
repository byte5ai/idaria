# 0457 — "Blueprint" replaces "archetype" as the product term

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (proposal PR #2666)
- **Replaces:** the product terms "archetype" / "Archetyp" and "archetype plugin" in
  [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md) and
  [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md); their decisions stay

## Context

The fixed basic form of an agent was called "archetype" / "Archetyp" (35 hits in the German UI)
and explained as "job profile" / "Berufsbild". Administrators did not connect the word with a
choice made once at creation, and "job profile" collided with an agent's job ("Mira, sales"). The
word should be one, the same in German and English
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)), say "fixed at
creation" and not sound like an agent template. The Agent Builder already shows a "Bauplan" that
means something else.

What is the basic form called?

## Considered Options

- **A — "Blueprint", in both languages.**
- **B — Keep "archetype":** matches the code, but lost because it needs an explanation wherever
  it appears.
- **C — "Agent type":** lost because it was retired on purpose: it suggests a type one can switch.

## Decision

Chosen option: **A**, because the word is understood without explanation and is the same in both
languages.

- **Blueprint:** the fixed basic form of an agent (today: standard or moderator). It is set when
  the agent is created and never switched. The **blueprint plugin** delivers one.
- The demarcation stays: a blueprint is not an agent template, not a working mode and not an
  agent's job. "Agent type" stays retired.
- Everything ADR-0015 and ADR-0022 decide stays, read with the new word, including that a
  blueprint plugin's database roles are opt-in.
- **The code names followed** in
  [ADR-0466](0466-an-agents-fixed-form-is-its-blueprint-in-code-schema-and-manifest.md): manifest
  kind and block, the stored names and the plugin SDK say `blueprint`. This record renames no
  identifier.

## Consequences

- 🟢 **Good:** One word in both languages that says "fixed form".
- 🔴 **Bad (accepted residual):** The Agent Builder's "Bauplan", the growing description of the
  agent being built, has the UI key `blueprint`; since the code follows the word (ADR-0466) the
  two share it, and the key's name is open. The near-alike pair "Standard-Agent" and "Standard-Ansprechpartner" stays open too.

## Rules

The rules that implement this decision: [DOC-29](../areas/product-docs.md#doc-29).

## Changes

- 2026-12-11, #2978: the open point on the code names is closed; the code says blueprint
  (ADR-0466).
