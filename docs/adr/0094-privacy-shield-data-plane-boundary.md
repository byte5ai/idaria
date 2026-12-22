# 0094 — Privacy Shield: tool results stay behind a data-plane boundary, the model works on a digest

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main); implemented in
  #119 (Privacy Shield v4), follow-ups #126, #153, #242, #431, #1402
- **Replaces:** on-wire tokenisation with a restore pass (the earlier Privacy Shield slices)

## Context

Agents read business records (ERP rows, calendar entries, uploaded tables) through tools, and a
tool result normally becomes part of the next model request. Earlier slices masked that text on
the wire: a named-entity sidecar replaced names with tokens and a restore pass mapped them back.
Its failure modes were partial-name leaks (a token followed by the surname it missed),
counter drift (one employee under two tokens in one result) and false-positive cascades (an
ordinary word tagged as an address). The drivers: masking must not depend on a detector finding
every name; filter, sort, join and count must stay exact; the user must read the real values; one
implementation, generic over data shape, with no per-instance tuning.

How does personal data from a data source stay out of a model request without depending on a
probabilistic detector?

## Considered Options

- **A — Data-plane boundary:** keep the raw result on the server, give the model a masked digest,
  run data operations as server-side verbs, and build the answer from the real rows.
- **B — On-wire tokenisation with restore:** the model reads the full text with only tokens
  replaced; removed for cause after the three failure modes above.
- **C — Tool-side annotations only:** each tool declares its personal fields; precise, but it
  covers only tools that declare them. Kept as an additive, masking-only layer, not as the boundary.
- **D — Intern start receipts too:** hides that a task started.

## Decision

Chosen option: **A**, because it is deterministic: no detector decides what crosses the wire, and
joins and sums do not depend on masking.

The Privacy Shield plugin provides `privacy.redact@1`, and the kernel hands it every tool result of
a turn, except the fixed list of the agent's own infrastructure tools; a long-running tool's start
receipt goes out as a copy the kernel rebuilds. The raw rows stay in a
store that lives for one turn. The model gets a digest: only fields of a few value types (number,
boolean, date, enum, id, label) may be clear, free text and unknown types are masked, and identity
patterns such as e-mail, IBAN or phone can only add masking. Filtering, sorting, grouping,
aggregating, counting and joining run on the real rows server-side; a derived result is
classified again. The answer is materialized from the real rows; a rendered table gives the model
only its shape, while the cells go to the user's canvas. The token
map, its restore pass and the sidecar are removed; the boundary has no setting. A result
whose interning fails never reaches the model; it gets a notice instead. The boundary covers tool
results; masking what the user types is separate and opt-in (ADR 0095).

## Consequences

- 🟢 **Good:** A name a detector would have missed does not reach the model through a
  digest, because no detector decides it.
- 🟢 **Good:** Figures in answers come from the rows, not the model's reading.
- 🔴 **Bad (accepted residual):** More machinery: dataset store, verb API, materializer, extra tool
  rounds.
- 🔴 **Bad (accepted residual):** The model cannot read free text in a result; document-shaped
  sources need the administrator bypass ([ADR-0092](0092-privacy-postures-bypass-and-org-clamp.md)).
- 🔴 **Bad (accepted residual):** Each tool on the fixed exempt list (memory, stored
  processes, follow-ups, choice prompts, attachments, file producers) passes its result as returned.
- 🔴 **Bad (accepted residual):** The boundary covers a turn's own model requests. A plugin's
  `ctx.llm` request outside a turn goes out as built; inside a guarded turn it is masked through
  the turn's privacy handle. A subscription-CLI turn on a guarded instance is refused
  without a privacy handle
  ([ADR-0017](0017-model-gateway-and-execution-contexts.md)).

## Rules

Implementing rules: [PRV-5](../areas/privacy-shield.md#prv-5),
[PRV-6](../areas/privacy-shield.md#prv-6).

## Changes

- 2026-12-17, #3255 (#3219): start receipts reach the model as kernel-rebuilt copies.
- 2026-12-17, #3276 (#3190): helper prose is read masked
  ([ADR-0485](0485-a-helpers-prose-answer-is-read-masked.md)).
- 2026-12-22 (#3467): a filed self-extension proposal's receipt is clear.
