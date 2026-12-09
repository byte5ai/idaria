# NNNN — <the decision, as a statement>

## Status

Proposed | Accepted | Superseded by [ADR-NNNN](NNNN-....md)

- **Date:** YYYY-MM-DD
- **Deciders:** <who agreed; a code owner other than the author>
- **Supersedes:** <ADR refs, if any>

<!--
At most 700 words for the whole file. An ADR records one decision that had real alternatives
and a lasting trade-off, and is at least one of: cross-cutting, an externally visible contract,
hard to reverse, a security or privacy posture, an accepted residual risk (ADR-0451).
No file paths, no internal function or class names, no error-code lists: those go into the
area spec. Public contract names (capabilities, routes, settings an operator sees) are fine.
A bugfix never needs an ADR. Once Accepted, this text does not change; a different direction
needs a new ADR that supersedes this one.
-->

## Context

<The force behind the decision in 2–5 sentences, ending with the question it answers.>

## Considered Options

- **A — <name>:** <one line>
- **B — <name>:** <one line, including why it lost>

## Decision

Chosen option: **A**, because <how it meets the drivers>.

<One short paragraph: what is now true, in terms a new team member understands without reading code.>

## Consequences

- 🟢 **Good:** <…>
- 🔴 **Bad (accepted residual):** <the risk the deciders accepted, stated so nobody re-opens it by accident>
- ⚪ **Neutral:** <follow-up this implies>

## Rules

The binding rules that implement this decision live in the area spec:
[<PREFIX>-n](../areas/<area>.md#prefix-n), [<PREFIX>-m](../areas/<area>.md#prefix-m).
