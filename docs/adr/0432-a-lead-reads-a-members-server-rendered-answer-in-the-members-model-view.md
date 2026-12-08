# 0432 — A lead reads a member's server-rendered answer in the member's model view

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** kernel maintainers (Factory, issue #2598)
- **Amends:** item 5 of [ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  (what "the member's answer as the member's own model wrote it" is when the
  Privacy Shield rendered that answer). Adds one optional field to the render
  contract of [ADR-0094](0094-privacy-shield-data-plane-boundary.md).

## Context and Problem Statement

A team member that answers with CRM or ERP data usually ends its turn with
`v4_render_answer` (ADR-0094): its model writes prose and a render directive,
the shield materializes the table and the sentence with the values from the
real rows, and the person gets that rendered answer. The member's model then
writes a closing line ("The values for opportunity 48 are in the table
above."), which the person never reads.

ADR-0387 item 5 gives the lead "the member's answer as the member's own model
wrote it". The kernel took that literally: the readable view was the closing
line. On idaria-dev a sales lead could not plan a follow-up because stage,
expected revenue and deadline of the opportunity were in the member's message
for the person, but not in what the lead's model read, not even the columns
the shield shows the member's model in clear text (numbers, dates, stage
names). What should the lead read of a server-rendered answer?

## Decision Drivers

- The lead must never get a value the member's shield kept from the member's
  model (ADR-0387 item 5, ADR-0094 invariant I1).
- The lead should read what the person read, as far as a model may read it;
  ADR-0387 already accepts that figures from the member's systems reach the
  lead's model.
- No new trust in a model: the cells come from the rows, not from a model's
  reading of them.
- Fail closed where the shield cannot say what the model may see.

## Considered Options

- **A — The render's model view.** The shield materializes the same answer a
  second time with every cell of a `sensitive-masked` column as `[masked]`
  and reports it as `PrivacyRenderedAnswer.modelText`. The member's turn hands
  it to the broker as its wire answer.
- **B — Tell the member to repeat the values.** Prompt the member's model to
  restate the figures in its closing text.
- **C — Give the lead the rendered text.** Hand the lead `text`, the answer
  with real values.

## Decision Outcome

Chosen option: **A**, because it gives the lead exactly the person's answer
minus what the shield withholds from a model, with the cells materialized from
ground truth.

1. **The shield reports a model view.** For every `v4_render_answer` the
   provider sets `PrivacyRenderedAnswer.modelText`: the same prose, column
   labels, rank column, truncation footer and unrendered-column note as
   `text`; `safe-cleartext` cells as rendered; every cell of a
   `sensitive-masked` column as `[masked]`, an empty one too (the Digest never
   says which rows of such a column hold a value). Several renders of one turn
   join it like `text`, and only when every render has one.
2. **A consultation run exports it.** When a consultation run's answer is a
   rendered answer with a model view, the run hands the broker that model view
   as its wire answer (`ConsultationRunScope.result.wireAnswer`), not the
   closing text. The person still gets `text`. This holds for a member that
   runs in process; a member on the subscription CLI (ADR-0195) exports no
   wire answer today and is unchanged.
3. **The checks of ADR-0387 stay.** The model view goes through the surrogate
   check of item 13 (the prose is model text in the turn's masked space) and
   then through the lead's shield detectors of item 5, exactly as the closing
   text did.
4. **Fail closed as before.** A rendered failure (`isError`, ADR-0078 #1097)
   or a provider that does not set `modelText` keeps the closing text, as
   before this ADR.
5. **Outside a team** the same wire answer is the `redacted` view: the
   consulting agent's model gets it, and it is also the member's message the
   people of that conversation see (the contribution, or the member's own bot
   post). They now see the masked table (safe cells, `[masked]` cells, the
   footers of the render) instead of the closing line.

### Consequences

- 🟢 **Good:** The lead can assess, compare and calculate with the figures the
  member showed the person (ADR-0387 item 6), without a value the member's
  model never saw.
- 🟢 **Good:** The figures are materialized from the rows, not repeated by a
  model.
- 🔴 **Bad (accepted, as in ADR-0387):** more of the member's system data
  reaches one more model: every `safe-cleartext` cell of the render, also
  beyond the 25 rows the Digest shows inline (up to the render's row cap).
  These are cells the shield classifies as safe for a model on the wire.
- 🔴 **Bad (accepted):** in a `redacted` consultation outside a team the
  people of the conversation see up to the render's row cap of safe cells
  where they saw one closing line before. The cells are those the shield
  classifies as safe on the wire; masked cells stay `[masked]`.
- ⚪ **Neutral:** `@idaria/plugin-api` gains an optional field (minor); the
  built-in privacy guard sets it from 0.17.0.

## Pros and Cons of the Options

### A — The render's model view

- 🟢 Deterministic, uses the shield's own classification.
- 🟢 Old providers keep working (optional field, fail closed).
- 🔴 One more rendering per render call.

### B — Tell the member to repeat the values

- 🟢 No contract change.
- 🔴 Seen on idaria-dev: the sentence with the values is itself part of the
  rendered answer, so the model never held the values to repeat.
- 🔴 A model's copy of figures is not ground truth.

### C — Give the lead the rendered text

- 🟢 Simplest.
- 🔴 Breaks ADR-0387 item 5 and ADR-0094: real values of masked columns would
  reach the lead's model.

## More Information

- Issue #2598 (E2E findings of the sales team on idaria-dev, B5).
- Code: `materialize` (`modelText`) in
  `middleware/packages/harness-plugin-privacy-guard/src/v4/materializer.ts`,
  `joinRenderedAnswers` in `.../v4/renderedAnswers.ts`, `keepRenderedModelView`
  and `exportConsultationResult` in
  `middleware/packages/harness-orchestrator/src/orchestrator.ts`.
- Tests: `middleware/test/privacyV4MaterializerModelView2598.test.ts`,
  `middleware/test/consultation/leadReadsRenderedAnswer2598.test.ts`.
