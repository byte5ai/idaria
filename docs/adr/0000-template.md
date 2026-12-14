# NNNN — <the decision, as a statement>

- **Date:** YYYY-MM-DD (when the decision was first made)
- **Deciders:** <who decided>
- **Replaces:** <the earlier approach or rule this ends, if any>

<!--
ADR-0451. Everything in docs/ holds; this file has no status. The pull request that adds or
changes it is the proposal; merging it makes it true.

At most 700 words. An ADR records one decision in force that had real alternatives with a
lasting trade-off, and is at least one of: cross-cutting, an externally visible contract, hard
to reverse, a security or privacy posture, an accepted residual risk. A fix that chooses between
real alternatives gets one; a fix with one sensible solution does not.
No file paths, no internal function or class names, no error-code lists: those go into the area
spec. Public contract names (capabilities, routes, settings an administrator sees) are fine.

When the decision changes: edit this file in the same pull request, move the old approach into
"Considered Options" with the reason it lost, and add a line under "Changes".
When the decision no longer holds: delete this file and add a row to REDIRECTS.md.
-->

## Context

<The force behind the decision in 2–5 sentences, ending with the question it answers.>

## Considered Options

- **A — <name>:** <one line>
- **B — <name>:** <one line, including why it lost>

## Decision

Chosen option: **A**, because <how it meets the drivers>.

<One short paragraph: what is true now, in terms a new team member understands without reading code.>

## Consequences

- 🟢 **Good:** <…>
- 🔴 **Bad (accepted residual):** <the risk we accepted, stated so nobody re-opens it by accident>

## Rules

The rules that implement this decision: `[<PREFIX>-n](../areas/<area>.md#prefix-n)`, `[<PREFIX>-m](../areas/<area>.md#prefix-m)` (links to the area spec's rule anchors).

## Changes

<!-- Only after the decision changed once it was merged. One line each. -->
- YYYY-MM-DD, #<PR>: <what changed and why>
