# 0451 — ADRs record decisions; area specs hold the rules

## Status

Proposed

- **Date:** 2026-12-09
- **Deciders:** owner (to accept), idaria product owner (proposal)
- **Supersedes:** the "every topic is covered by ADRs" rule of 2026-11-25 (`AGENTS.md`, "ADR-Abgleich");
  refines [ADR-0157](0157-spec-driven-workflow-and-worktree-discipline.md) (division of labour between documents)

## Context and Problem Statement

Since 2026-11-25 every rule, contract and default goes into an ADR. By 2026-12-09 there are 366
records, 273 of them written in ten days, 102 of them in `fix:` pull requests. A median record
names 16 functions or paths, so the code moves under it: 321 records were edited after they
were written, and 34 of 59 supersessions came within a day of the record they replace. Every
task must start by reading the area's records; for the plugin platform that is about 130k
tokens. Records that change daily and cannot be read in full do not settle anything.

How do we keep reasoning durable and rules findable without one format doing both jobs?

## Decision Drivers

- A decision must not move once accepted; an implementation rule must move with the code.
- An agent must be able to read everything binding for one area in one sitting.
- ADR numbers are cited about 12,000 times in code, tests, changelog and other ADRs; citations must keep resolving.

## Considered Options

- **A — Two layers:** short immutable ADRs for decisions, one living spec per area for the rules.
- **B — One layer with size limits.** A rule still changes with the code.
- **C — Only `specs/`.** Loses rejected options and accepted risk.
- **D — A with fresh numbers.** Breaks every citation.

## Decision Outcome

Chosen option: **A**: each kind of content gets the lifecycle it needs, and every number stays valid.

- **An ADR records one decision:** real alternatives, a lasting trade-off, and one of: cross-cutting,
  externally visible contract, hard to reverse, security or privacy posture, accepted residual risk.
  At most 700 words. No file paths and no internal function or class names; public contract names
  (capabilities, routes, settings an operator sees) are allowed. Immutable once Accepted, as before.
- **An area spec holds the rules:** `docs/areas/<area>.md`, one per area of the topic map, at most
  4,000 words (split the area when it grows past that). Numbered rules, each tagged with the ADR it
  serves. Edited in the same pull request as the code it describes; no supersession needed.
- **Numbers are permanent.** Every original record is kept word for word in `docs/adr/archive/`.
  A decision that stays keeps its number and file name and is rewritten to the new form once;
  records describing the same decision fold into the lowest number. A record that is only a rule,
  or no longer binds, keeps its number in `docs/adr/archive/REDIRECTS.md`, which points to its ADR,
  spec rule or successor. Numbers are never reused.
- **No ADR from a bugfix.** A `fix:` pull request changes an area spec, not the ADR set.
- **Accepted means agreed before merge** by a code owner other than the author.
- **Reading rule:** before a task, read the area spec and the live ADRs it lists; the archive is history.
- **Enforcement:** `adrIndexGuard.test.ts` checks the word budgets, that every live ADR is in the
  index and in at least one area spec, and that every archived number has a redirect.
- **Migration:** the one-time rewrite that moves the existing records into this shape follows
  `docs/adr-migration/PLAN.md`. It is the single exception to "accepted ADRs are never rewritten";
  the archive keeps the originals.

### Consequences

- 🟢 **Good:** Rule changes stop producing new ADRs and same-day supersessions.
- 🟢 **Good:** The binding text per area drops from up to ~130k tokens to a bounded spec plus a few short ADRs.
- 🔴 **Bad:** A rule's history lives in the spec's git history, not in a chain of records.
- 🔴 **Bad (accepted residual):** The migration reclassifies about 366 records in one go; a wrong
  cut is fixed by a follow-up ADR or spec edit, using the archived original.
- ⚪ **Neutral:** `AGENTS.md` ("ADR-Abgleich"), the PR template, the ADR template and
  `docs/adr/README.md` change with the migration.
