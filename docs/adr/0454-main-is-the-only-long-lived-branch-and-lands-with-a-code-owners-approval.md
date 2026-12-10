# 0454 — `main` is the only long-lived branch; a pull request lands with one code owner's approval, enforced on the server

## Status

Accepted

- **Date:** 2026-12-09
- **Deciders:** owner (decision of 2026-12-09), platform engineering
- **Supersedes:** [ADR-0157](0157-spec-driven-workflow-and-worktree-discipline.md) in part (the
  local `.hooks/pre-push` guard and its `ALLOW_PUSH_TO_MAIN` override)

## Context and Problem Statement

`CONTRIBUTING.md` asked for "at least one maintainer approval", but nothing named the
maintainers and the ruleset "Protect Main" requires a pull request and five checks, not a
review. Direct pushes to `main` were also refused by a local `.hooks/pre-push` hook that only
works where `core.hooksPath` is set and that anyone can skip with `ALLOW_PUSH_TO_MAIN=1`.
Several people and parallel agent sessions now deliver into `main`, some of it larger work that
takes weeks. Releases are cut by hand from `main` (ADR-0453), so `main` must hold only reviewed
code at all times. Which branches exist, who has to approve what lands, and what enforces it?

## Decision Drivers

- Only reviewed and tested code reaches `main`; `main` is always releasable.
- One place that says who may approve (and, by ADR-0453, who may release).
- Rules that hold for every contributor and agent, not only for clones with hooks switched on.
- Larger features must be possible without a second long-lived branch that drifts.
- Review must not become a bottleneck that needs two people for every change.

## Considered Options

- **A — `main` as the only long-lived branch; topic branches into it; one approval from a code
  owner in `.github/CODEOWNERS`; the server ruleset enforces it; no local pre-push hook.**
- **B — A disposable integration branch (`lab`) next to `main` for unreviewed work in progress.**
- **C — A long-lived `develop` branch merged into `main` for each release (GitFlow).**
- **D — Version branches (`x.y`) for maintenance next to `main` for the next version.**
- **E — Option A with two code-owner approvals.**

## Decision Outcome

Chosen option: **A**.

- **Branches.** `main` is the only long-lived branch. Every change starts as a topic branch from
  `main` (`feat/…`, `fix/…`, …) and ends in a squash-merged pull request into it (ADR-0437).
- **Larger features** are built on one branch and land in one pull request. The draft pull
  request opens on the first day, so CI runs on every push and code owners can follow the work.
  `main` is merged into the branch at least weekly; with more than one person on the branch,
  merge rather than rebase. The same gates apply as for any other pull request.
- **Approval.** A pull request into `main` needs one approval from any code owner listed in
  `.github/CODEOWNERS`. A push after an approval dismisses it, and the most recent push has to be
  approved by someone other than its pusher.
- **Enforcement is the server's.** The ruleset on `main` refuses direct pushes, force pushes and
  merges without the approval and the required checks. `.hooks/pre-push` is removed;
  `.hooks/pre-commit` (worktree discipline, ADR-0157) stays and `script/setup` still activates
  it. The owner's emergency bypass stays as described in `AGENTS.md`, with a changelog fragment.

### Consequences

- 🟢 **Good:** One file names who approves and who releases (ADR-0453).
- 🟢 **Good:** The rule holds for everyone the same way, including agents in fresh clones without
  hooks.
- 🟢 **Good:** One approval keeps small fixes fast; the reviewer is always a code owner.
- 🔴 **Bad:** A larger feature still ends in a large pull request. The draft-from-day-one rule
  spreads the review over the work but does not make it smaller.
- 🔴 **Bad:** A direct push to `main` is now refused by the server instead of locally, so the
  feedback comes one step later.
- ⚪ **Neutral:** The approval rules are ruleset settings on GitHub ("Require review from Code
  Owners", one approval, dismiss stale approvals, require approval of the most recent push).
  They are changed by the owner in the repository settings, not by this record's pull request;
  until then the approval rule is documented but not enforced.

## Pros and Cons of the Options

### A — One long-lived branch, one code-owner approval, server-enforced

- 🟢 One source of truth; no merges between long-lived branches.
- 🔴 Unfinished larger work stays on its branch until it is reviewed as a whole.

### B — Disposable `lab` integration branch

- 🟢 Work in progress can be tried before its review.
- 🔴 Resetting it on each release breaks long-running work, and a branch cut from it carries other
  people's unreviewed commits into a pull request.

### C — `develop` (GitFlow)

- 🟢 Familiar.
- 🔴 Either gated like `main` (a duplicate) or ungated, in which case the `develop` → `main` pull
  request is too large to review; hotfixes have to be merged back.

### D — Version branches

- 🟢 Lets an old version get fixes while the next one takes breaking changes.
- 🔴 idaria is a public preview with no maintenance promise for old versions (README), so a
  maintenance branch would carry nothing; every fix would need a branch decision and a merge-up.

### E — Two code-owner approvals

- 🟢 Two pairs of eyes on every change.
- 🔴 Doubles the review load for every fix; GitHub cannot count the author's own approval, so it
  needs a custom check.

## More Information

- `.github/CODEOWNERS`, `CONTRIBUTING.md` ("Branches", "Pull request workflow", "Larger
  features"), `AGENTS.md` ("Git Workflow & Engineering Standards").
- [ADR-0157](0157-spec-driven-workflow-and-worktree-discipline.md),
  [ADR-0437](0437-main-lands-without-up-to-date-via-rest-squash-merge.md),
  [ADR-0453](0453-releases-are-cut-by-hand-by-a-code-owner.md).
