# 0451 — Docs state what holds: ADRs record decisions, area specs hold the rules

- **Date:** 2026-12-09
- **Deciders:** product owner
- **Replaces:** the "every topic is covered by ADRs" rule of 2026-11-25 and the `Proposed` and
  `Superseded` states; refines [ADR-0157](0157-spec-driven-workflow-and-worktree-discipline.md)

## Context

Since 2026-11-25 every rule, contract and default became an ADR: 366 records by 2026-12-09, 273 of
them written in ten days. A median record names 16 functions or paths, so the code moves under it:
321 records were edited after they were written, 34 of 59 supersessions came within a day. Records
marked `Proposed` or `Superseded` keep text in the docs that does not hold, and an agent reads it
as binding. Reading an area's records before a task costs up to 130k tokens.

How do we keep the reasoning and the rules findable, current and short?

## Considered Options

- **A — Fact-only docs, two layers:** short ADRs for decisions, one spec per area for the rules,
  both always current.
- **B — Keep immutable ADRs with `Superseded` chains.** Leaves outdated text in the reading path.
- **C — Only specs.** Loses the rejected options and the risks we accepted.
- **D — A with fresh numbers.** Breaks about 12,000 citations in code, tests and changelog.

## Decision

Chosen option: **A**.

- **Docs state what holds.** Nothing in `docs/` is a proposal, a plan or a superseded text.
  Proposals live in pull requests, issues and discussions; the pull request that adds or changes
  a doc is its proposal, and merging it makes the doc true. ADRs carry no status.
- **An ADR records one decision in force:** real alternatives with a lasting trade-off, and one of:
  cross-cutting, externally visible contract, hard to reverse, security or privacy posture, accepted
  residual risk. A fix that chooses between real alternatives gets one too; a fix with one sensible
  solution does not. At most 700 words; no file paths, no internal function or class names.
- **A changed decision is edited in place,** under its number. The old approach moves into
  "Considered Options" with the reason it lost, and "Changes" gets a line: date, pull request, why.
  A decision that no longer holds is deleted; `docs/adr/REDIRECTS.md` names what replaced it.
- **An area spec holds the rules:** `docs/areas/<area>.md`, one per area, at most 4,000 words,
  numbered rules tied to the ADR they serve, describing what the code does. A spec rule changes in
  the pull request that changes the code. Loosening a security, privacy or auth rule also changes
  the ADR that records the posture; tightening or clarifying one does not.
- **Numbers are permanent.** Records that hold the same decision fold into the lowest number; every
  number that leaves has a row in `REDIRECTS.md` with a link to its last text in git history.
- **Review:** every merge needs the approval of a code owner other than the author ([ADR-0454](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md)).
- **Reading rule:** before a task, read the area spec and the ADRs it lists. Git history is history.
- **Enforcement:** a guard test checks budgets, the index, that every ADR is linked from
  an area spec, and that every redirect resolves.
- **Migration:** the existing records move into this shape in the pull request that adds this
  record. Where code and a record disagree, the spec states what the code does and the deviation
  becomes an issue.

## Consequences

- 🟢 **Good:** What an agent or a person reads in `docs/` holds; there is nothing to filter out.
- 🟢 **Good:** The binding text per area drops from up to ~130k tokens to a bounded spec plus a few short ADRs.
- 🟢 **Good:** Citations keep resolving, through the same number or the redirect.
- 🔴 **Bad:** An ADR is no longer immutable; the pull request and git history are its record.
- 🔴 **Bad (accepted residual):** The migration reclassifies about 370 records at once; a wrong cut
  is fixed by a later pull request, using the original from git history.


## Rules

The rules that implement this decision: [DOC-12](../areas/product-docs.md#doc-12),
[DOC-13](../areas/product-docs.md#doc-13), [DOC-14](../areas/product-docs.md#doc-14),
[DOC-15](../areas/product-docs.md#doc-15), [DOC-16](../areas/product-docs.md#doc-16),
[DOC-17](../areas/product-docs.md#doc-17), [DOC-18](../areas/product-docs.md#doc-18),
[DOC-19](../areas/product-docs.md#doc-19), [DOC-22](../areas/product-docs.md#doc-22),
[CIP-7](../areas/ci-process.md#cip-7).

## Changes

- 2026-12-14, #3093: the kernel handoff is deleted; its rules are in the area specs.
