# 0455 — "Konsultation" is agent asks agent, "Rückfrage" is agent asks person

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (proposal PR #2666)
- **Replaces:** the German term "Rückfrage" for a consultation in the glossary; the rules of
  [ADR-0018](0018-consultation-instead-of-delegation.md) stay

## Context

The glossary translated "consultation" (one agent asks another agent) as "Rückfrage". In the UI
"Rückfrage" (25 hits) mostly means that, but once it means an agent asking the person, and
"Konsultation" (2) appears beside it. German speakers read "Rückfrage" as a question back to the
one who asked. One word has one meaning
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)), the German word
should be the cognate of the English and code name `consultation`, and the question of an agent to
the person had no term at all.

Which word names which of the two?

## Considered Options

- **A — Swap: "Konsultation" for agent asks agent, "Rückfrage" for agent asks person.**
- **B — Keep "Rückfrage" for agent asks agent and find a new word for agent asks person:** no
  change for existing texts, but lost because it goes against the everyday meaning of the word,
  and the German and the English name stay different.

## Decision

Chosen option: **A**, because both things get a name and the German word matches the English one
and the code name.

- **Consultation / Konsultation:** one agent asks another agent, as a colleague, for a
  contribution. Everything ADR-0018 decides about it stays, including that a consulted agent
  answers as itself and that a team's lead may ask its members.
- **Clarifying question / Rückfrage:** an agent asks the person before it goes on. This is a new
  glossary term.
- **Delegation** is not used: there is no delegation between agents (ADR-0018). The MCP setting
  that carried the word is "Anmeldung als Nutzer" / "sign-in as the user".

The code name `consultation` stays. Whether the code names of the clarifying question and of the
sign-in as the user follow is open and comes, if at all, in pull requests of their own. This
record renames no identifier.

## Consequences

- 🟢 **Good:** The German word matches the English one and the code name.
- 🟢 **Good:** The agent's question to the person has a name.
- 🔴 **Bad (accepted residual):** Against the earlier glossary the two words change places. Texts
  written between 2026-11-19 and 2026-12-11 use "Rückfrage" for a consultation and must be read
  with their date; a swap is easier to misread than a new word.

## Rules

The rules that implement this decision: [DOC-27](../areas/product-docs.md#doc-27).

## Changes
