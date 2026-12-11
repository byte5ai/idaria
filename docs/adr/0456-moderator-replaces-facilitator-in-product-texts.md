# 0456 — "Moderator" and "moderation" replace "facilitator" and "facilitation" in product texts

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (Confluence "idaria - Glossar", proposal PR #2666)
- **Supersedes:** the product terms "facilitator" and "facilitation" in [ADR-0022](0022-native-facilitators-as-an-archetype-plugin.md), [ADR-0023](0023-facilitator-working-modes-settings-and-channel-readiness.md), [ADR-0026](0026-facilitation-sessions-linked-conversations-and-spoken-contributions.md) and [ADR-0029](0029-facilitator-acceptance-matrix-and-ci.md). Their decisions stay.

## Context and Problem Statement

The agent that leads a group impartially through a process was called "Facilitator" in
both languages (55 hits in the German UI), while its process was already called
"Moderation" in German. Two words from different roots for the actor and its activity.
What are the two called?

## Decision Drivers

- One word per thing, and actor and activity from one root (ADR-0453).
- German-speaking users know "Moderator" and "Moderation"; "Facilitator" needs explaining.
- The code, the blueprint id `facilitator`, the plugin `idaria-agent-facilitator`, its
  tables and the acceptance matrix carry the old word.

## Considered Options

- **A — Keep "Facilitator" and "Facilitation".**
- **B — "Moderator" and "Moderation" in product texts; code names decided later.**
- **C — Rename product texts and code together.**

## Decision Outcome

Chosen option: **B**.

- **Moderator:** an agent that leads a group of people impartially through a shared
  process. **Moderation:** that process, from preparation to follow-up. Both words are the
  same in German and English.
- **Session / Sitzung** means only a part of a moderation: a chat phase or a live meeting.
- Product texts (UI, help, docs, `terminology.md`, the specs
  `specs/2042-agents-as-virtual-employees/spec.md` and
  `specs/2043-native-facilitators/spec.md`) use the new words. The spec directory keeps its
  name.
- **Code names stay for now and are open:** the blueprint id `facilitator`, the package
  and repository `idaria-agent-facilitator`, `facilitatorContract.ts`, error codes such as
  `facilitator_contract_violation`, tables and events. Whether they become `moderator` /
  `moderation` is decided when the code is due, in a pull request of its own with an ADR
  (the blueprint id is stored in `agents.archetype` and declared in a manifest). This
  record renames no identifier.
- Everything ADR-0022, ADR-0023, ADR-0026, ADR-0029, ADR-0030 and ADR-0031 decide stays,
  read with the new words.

### Consequences

- 🟢 **Good:** actor and activity share a root; the German UI needs no explanation.
- 🔴 **Bad:** product word and code name differ ("Moderator" is an agent of the blueprint
  `facilitator`) until the open point is closed.
- 🔴 **Bad:** "moderation" also means content moderation elsewhere in the industry;
  idaria has no such feature, and the glossary defines the word.
- ⚪ **Neutral:** the acceptance matrix in `idaria-agent-facilitator`
  (`docs/acceptance-matrix.md`) and that plugin's user texts follow in that repository;
  the criteria numbers 1 to 64 of spec B §9 do not change.

## Pros and Cons of the Options

### A — Keep "Facilitator"

- 🟢 Matches the code.
- 🔴 Two roots for actor and activity; unfamiliar to German users.

### B — "Moderator" in product texts, code later

- 🟢 Fixes what people read now; leaves the stored id for a reviewed migration.
- 🔴 Differing names for a while.

### C — Texts and code together

- 🔴 Touches the stored blueprint id, a published plugin and its repository in the same
  step as a wording change.

## More Information

- [`docs/terminology.md`](../terminology.md) carries the terms; its sections "Naming rules",
  "Split words", "Retired terms" and "Open points" are the working form of this record.
- Order of the change: glossary (this pull request), then the UI texts in
  `byte5ai/idaria-admin` (`messages/de/`, `messages/en/`) with a pin bump here, then the
  code, one pull request per term, with an ADR where a contract is touched (plugin-api,
  channel-sdk, manifest kinds, HTTP fields, migrations).
