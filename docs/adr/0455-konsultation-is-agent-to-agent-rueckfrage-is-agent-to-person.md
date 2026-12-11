# 0455 — "Konsultation" is agent asks agent, "Rückfrage" is agent asks person

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (Confluence "idaria - Glossar", proposal PR #2666)
- **Supersedes:** the German term "Rückfrage" for a consultation in `docs/terminology.md`. The rules of [ADR-0018](0018-consultation-instead-of-delegation.md), [ADR-0379](0379-a-consulted-agent-answers-as-itself-or-is-not-consulted.md) and [ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md) stay.

## Context and Problem Statement

The glossary translated "consultation" (one agent asks another agent) as "Rückfrage". In
the UI "Rückfrage" (25 hits) mostly means that, but once it means an agent asking the
person, and "Konsultation" (2) appears beside it. German speakers read "Rückfrage" as a
question back to the one who asked. Which word names which of the two?

## Decision Drivers

- One word has one meaning (ADR-0453).
- The German word should be the cognate of the code and English name `consultation`.
- The question of an agent to the person had no term at all.

## Considered Options

- **A — Keep "Rückfrage" for agent asks agent** and find a new word for agent asks person.
- **B — Swap: "Konsultation" for agent asks agent, "Rückfrage" for agent asks person.**

## Decision Outcome

Chosen option: **B**.

- **Consultation / Konsultation:** one agent asks another agent, as a colleague, for a
  contribution. Everything ADR-0018, ADR-0379 and ADR-0387 decide about it stays.
- **Clarifying question / Rückfrage:** an agent asks the person before it goes on. This is
  a new glossary term.
- **Delegation** is not used: there is no delegation between agents (ADR-0018). The MCP
  setting that carried the word is "Anmeldung als Nutzer" / "sign-in as the user".
- **Code:** `consultation` stays. Whether `ask` becomes `clarifying_question` and
  `delegation` becomes `sign_in_as_user` is open and comes, if at all, in pull requests of
  their own. This record renames no identifier.

### Consequences

- 🟢 **Good:** the German word matches the English one and the code name.
- 🟢 **Good:** the agent's question to the person has a name.
- 🔴 **Bad:** against the earlier glossary the two words change places; texts written
  between 2026-11-19 and this record use "Rückfrage" for a consultation and must be read
  with their date.
- ⚪ **Neutral:** the UI texts follow in `byte5ai/idaria-admin`.

## Pros and Cons of the Options

### A — Keep "Rückfrage" for agent asks agent

- 🟢 No change for existing texts.
- 🔴 Against the everyday meaning of the word; German and English name differ.

### B — Swap

- 🟢 Cognate names; both things named.
- 🔴 A swap is easier to misread than a new word.

## More Information

- [`docs/terminology.md`](../terminology.md) carries the terms; its sections "Naming rules",
  "Split words", "Retired terms" and "Open points" are the working form of this record.
- Order of the change: glossary (this pull request), then the UI texts in
  `byte5ai/idaria-admin` (`messages/de/`, `messages/en/`) with a pin bump here, then the
  code, one pull request per term, with an ADR where a contract is touched (plugin-api,
  channel-sdk, manifest kinds, HTTP fields, migrations).
