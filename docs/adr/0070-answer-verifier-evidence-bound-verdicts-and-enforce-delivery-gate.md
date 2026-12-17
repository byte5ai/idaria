# 0070 — The fact check binds verdicts to excerpts; `enforce` is a delivery gate that fails closed

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; implemented in #1267 (honest states, enforce buffering), #1367
  (release unconfirmed answers), #1613 (Odoo confirmation), #1407/#1431 (rendered rows are system
  data, disclaimer paragraph removed), #1670 (decision model as first judge)
- **Replaces:** —

## Context

An agent's answer can state amounts, dates, record references and totals that no tool result backs.
The fact check tests an answer after the turn. The drivers: "could not be checked"
must never read as "checked and found nothing wrong"; a refuted answer must not reach the user when
the gate is on, while an unconfirmed answer is not a wrong one; calibrating the fact check must not
touch delivery; rows the Privacy Shield rendered on the server are system data, not model claims;
and an install without the fact check keeps answering.

What may a verdict claim, what does the user receive while and after the check runs, and what
happens when the fact check itself cannot run?

## Considered Options

- **A — Excerpt-bound verdicts, `shadow` observes, `enforce` gates:** `enforce` holds every answer
  until the verdict and withholds it on a contradiction or an unavailable fact check.
- **B — Advisory only:** always deliver and attach a badge; lost because a refuted figure reaches
  the user with a small badge next to it.
- **C — Strict gate:** deliver only fully confirmed answers; the strongest guarantee, but lost
  because most answers contain something no check can confirm, so the product would withhold
  routinely.
- **User-written values as unfetched data:** lost; it withholds answers repeating the user's figures.
- **User-written values released unconfirmed:** lost; the message is evidence at hand.

## Decision

Chosen option: **A**, because its states are honest, it fails closed where it matters, and `shadow`
lets administrators calibrate the fact check before it affects delivery.

What is true now: hard claims are re-checked against the source system and soft claims are judged
against the excerpts; an unfetched hard claim that only repeats a value from the user's message is
re-read against its record, else verified against the message; contradictions found without
extraction block on every path. A verdict is bound to its claims: `approved` only when nothing was
left uncovered and every extracted claim is verified, `approved_with_disclaimer` when only part was
checked, `skipped` when nothing could be checked, `unavailable` when extraction failed; the badge
comes from the claims, not the status.
`shadow` is the default: the answer goes out unchanged and the verdict follows. In `enforce` the
answer is held until the verdict, with only a closed list of progress and liveness events passing;
a refuted answer or one that could not be checked is withheld and replaced by a notice. A
contradiction buys at most one correction retry. Control-flow outputs (choice cards, forms, slot
pickers, consent prompts, degraded turns) pass without a verdict; a privacy-rendered answer is
judged by its model's prose, and an answer the fact check may not see behind the Privacy Shield is
withheld. The fact-check capability is published only when enabled and configured.

## Consequences

- 🟢 **Good:** A green badge always means every claim was checked and confirmed (a user-written
  value the record cannot settle, by the message).
- 🟢 **Good:** In `enforce`, no model text reaches a client before the verdict.
- 🔴 **Bad (accepted residual):** `enforce` removes live text streaming; the answer arrives in one
  piece after extraction and judging.
- 🔴 **Bad (accepted residual):** An answer whose claims could not be confirmed still goes out in
  `enforce`, and only the badge says so (#1367): stricter than B, laxer than C.
- 🔴 **Bad (accepted residual):** The trigger router is pattern-based; an answer without a strong
  signal is `skipped`.
- 🔴 **Bad (accepted residual):** Agents on the subscription-CLI runtime and routines are not gated.
- 🔴 **Bad (accepted residual):** A claim the model leaves out of a list below the request limit is
  beyond any check.

## Rules

The rules that implement this decision: [TRN-3](../areas/turn-pipeline.md#trn-3),
[TRN-4](../areas/turn-pipeline.md#trn-4), [TRN-5](../areas/turn-pipeline.md#trn-5).

## Changes

- 2026-12-17, #3261 (#3198): a claim repeating a user-written value is re-read against its record, else
  verified against the message.
