# 0457 — "Blueprint" replaces "archetype" as the product term

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (Confluence "idaria - Glossar", proposal PR #2666)
- **Supersedes:** the product terms "archetype" / "Archetyp" and "archetype plugin" in [ADR-0015](0015-agent-archetypes-and-archetype-plugins.md), [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md) and [ADR-0166](0166-archetype-plugin-database-roles-are-opt-in.md). Their decisions stay.

## Context and Problem Statement

The fixed basic form of an agent was called "archetype" / "Archetyp" (35 hits in the
German UI) and explained as "job profile" / "Berufsbild". Administrators did not connect
the word with a choice made once at creation, and "job profile" collided with an agent's
job ("Mira, sales"). What is the basic form called?

## Decision Drivers

- One word, the same in German and English (ADR-0453).
- The word must say "fixed at creation", and must not sound like an agent template.
- The Agent Builder already shows a "Bauplan" (UI key `blueprint`) that means something
  else.

## Considered Options

- **A — Keep "archetype".**
- **B — "Blueprint", in both languages.**
- **C — "Agent type".**

## Decision Outcome

Chosen option: **B**.

- **Blueprint:** the fixed basic form of an agent (today: standard or moderator). It is
  set when the agent is created and never switched. The **blueprint plugin** delivers one.
- The demarcation stays: a blueprint is not an agent template, not a working mode and not
  an agent's job. "Agent type" stays retired.
- Everything ADR-0015, ADR-0022 and ADR-0166 decide stays, read with the new word.
- **Code names stay for now and are open:** the manifest kind `archetype`, the column
  `agents.archetype`, `archetype.agent_settings`, `AgentProfile.archetypeSettings` and the
  archetype registry. Whether they become `blueprint` is decided when the code is due, in
  a pull request of its own with an ADR (manifest kind, plugin-api, a migration). This
  record renames no identifier.
- **Open:** the Agent Builder's "Bauplan" (UI key `blueprint`), the growing description of
  the agent being built, needs another key if the code follows the word. The near-alike
  pair "Standard-Agent" and "Standard-Ansprechpartner" stays open too.

### Consequences

- 🟢 **Good:** one word in both languages that says "fixed form".
- 🔴 **Bad:** product word and code name differ until the open point is closed.
- 🔴 **Bad:** the UI key `blueprint` in the Agent Builder means something else today.
- ⚪ **Neutral:** UI texts follow in `byte5ai/idaria-admin`; texts of
  `idaria-agent-facilitator` in that repository.

## Pros and Cons of the Options

### A — Keep "archetype"

- 🟢 Matches the code.
- 🔴 Needs an explanation wherever it appears.

### B — "Blueprint"

- 🟢 Understood without explanation; same word in both languages.
- 🔴 Collides with the Builder's "Bauplan" key.

### C — "Agent type"

- 🔴 Retired on purpose: it suggests a type one can switch.

## More Information

- [`docs/terminology.md`](../terminology.md) carries the terms; its sections "Naming rules",
  "Split words", "Retired terms" and "Open points" are the working form of this record.
- Order of the change: glossary (this pull request), then the UI texts in
  `byte5ai/idaria-admin` (`messages/de/`, `messages/en/`) with a pin bump here, then the
  code, one pull request per term, with an ADR where a contract is touched (plugin-api,
  channel-sdk, manifest kinds, HTTP fields, migrations).
