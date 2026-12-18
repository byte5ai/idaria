# 0487 — The citation rule rides on the knowledge-graph result that carries the ids

- **Date:** 2026-12-17
- **Deciders:** idaria maintainers (issue #3201)
- **Replaces:** the always-on citation section of the system prompt, which no prompt builder
  spliced in any more

## Context

The fact check demands a `[ref:<id>]` marker in an answer whose turn got citable ids (an entity
`id`, a past turn's `turnId`) from `query_knowledge_graph`, and blocks an answer without one. The
rule telling the model so was a fixed section of the system prompt. When the runtime that built
that prompt was replaced, the section was silently dropped, and every correct graph answer was
flagged, regenerated or withheld for a rule the model never got. Where does the model learn the
citation rule, so that it applies exactly where the check applies?

## Considered Options

- **A — The graph result carries the rule:** every `query_knowledge_graph` result that names a
  citable id puts a citation instruction first, with the marker format and one of its own ids as
  the example. The tool description says such a field may come.
- **B — A section of the system prompt, restored:** lost because it was always on, so it
  threatened a block on turns without the tool, without citable ids or behind a Privacy Shield,
  where the check demands nothing; it sat far from the ids it is about; and it could vanish again
  in a prompt refactor without any check noticing.
- **C — The kernel inserts the markers itself:** lost because the kernel cannot tell which sentence
  rests on which result. Markers it set would be attributions it guessed, and the check that a
  marker names a real source would then prove nothing.
- **D — The fact check resolves sources from the run trace instead of markers:** lost because "the
  graph was called" is all the trace says. An answer that invents a fact next to a graph call would
  pass, and the marker-guided lookup of the claim's record would lose its handle.
- **E — Drop the citation check:** lost for the same reason as D, and it would loosen a check the
  answer gate relies on.

## Decision

Chosen option: **A**, because the rule and the demand derive from the same text: the check demands
a marker when the result the model received names a citable id, and the result carries the rule
exactly then, read with the same keys. Nothing has to be kept in step by hand.

The model learns the rule where it reads the ids, in the turn it needs it, with a real id as the
example. A result with no citable id (an error, counts, no hits) carries no rule, and no marker is
demanded for it. Behind a Privacy Shield the model gets a digest instead of the result, so neither
the ids nor the rule reach it, and the check demands nothing. The rule states what the check demands:
once a result named an id, the answer needs a marker; one the results do not bear on says so and
cites the ids it checked.

Only the asking model's own graph results put it under the rule. A result inside a helper's or a
consulted agent's run reached that run's model with its rule; its ids stay citable for the asking
model, which may pass a colleague's markers on, but no marker is demanded of it.

## Consequences

- 🟢 **Good:** A correct graph answer is no longer blocked for a rule the model never got; the
  first attempt carries its markers.
- 🟢 **Good:** The rule cannot drift away from the check: a test fails when a result names a
  citable id without the rule, or carries the rule without one.
- 🔴 **Bad (accepted residual):** A model that ignores a rule it was given still costs one
  correction retry, or gets its answer withheld where no retry runs.
- 🔴 **Bad (accepted residual):** Each result with citable ids carries the instruction again; a
  turn with several graph calls pays it several times.

## Rules

The rules that implement this decision: [TRN-78](../areas/turn-pipeline-fact-check.md#trn-78).

## Changes
