# 0456 — "Moderator" and "moderation" replace "facilitator" and "facilitation" in product texts

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (proposal PR #2666)
- **Replaces:** the product terms "facilitator" and "facilitation" in
  [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md); its decision stays

## Context

The agent that leads a group impartially through a process was called "Facilitator" in both
languages (55 hits in the German UI), while its process was already called "Moderation" in German:
two words from different roots for the actor and its activity. German-speaking users know
"Moderator" and "Moderation"; "Facilitator" needs explaining. Each thing gets one word
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)). The code, the
stored blueprint id, the published plugin with its repository, its tables and the acceptance
matrix carry the old word.

What are the actor and its activity called?

## Considered Options

- **A — "Moderator" and "moderation" in product texts; code names decided later.**
- **B — Keep "Facilitator" and "Facilitation":** matches the code, but lost because actor and
  activity keep two roots and the word is unfamiliar to German users.
- **C — Rename product texts and code together:** lost because it touches the stored blueprint id,
  a published plugin and its repository in the same step as a wording change.

## Decision

Chosen option: **A**, because it fixes what people read now and leaves the stored id for a
reviewed migration.

- **Moderator:** an agent that leads a group of people impartially through a shared process.
  **Moderation:** that process, from preparation to follow-up. Both words are the same in German
  and English.
- **Session / Sitzung** means only a part of a moderation: a chat phase or a live meeting.
- Product texts (UI, help, docs, the glossary and the two specs of the agent model and of the
  moderator) use the new words.
- **Code names stay for now and are open:** the blueprint id `facilitator`, the plugin
  `idaria-agent-facilitator` and its repository, and the error codes, tables and events that carry
  the word. Whether they become `moderator` / `moderation` is decided when the code is due, in a
  pull request of its own with an ADR, because the blueprint id is stored with every such agent
  and declared in a manifest. This record renames no identifier.
- Everything ADR-0022 decides stays, read with the new words.

## Consequences

- 🟢 **Good:** Actor and activity share a root; the German UI needs no explanation.
- 🔴 **Bad (accepted residual):** Product word and code name differ ("Moderator" is an agent of
  the blueprint `facilitator`) until the open point is closed.
- 🔴 **Bad (accepted residual):** "Moderation" also means content moderation elsewhere in the
  industry; idaria has no such feature, and the glossary defines the word.

## Rules

The rules that implement this decision: [DOC-28](../areas/product-docs.md#doc-28).

## Changes
