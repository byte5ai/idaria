# 0454 — `main` is the only long-lived branch; a pull request lands with one code owner's approval, enforced on the server

- **Date:** 2026-12-09
- **Deciders:** owner (decision of 2026-12-09), platform engineering
- **Replaces:** the local pre-push guard of
  [ADR-0157](0157-spec-driven-workflow-and-worktree-discipline.md) and its override; "at least one
  maintainer approval" without a named list of maintainers

## Context

The contributing guide asked for a maintainer's approval, but nothing named the maintainers, and
the server rules on `main` required a pull request and five checks, not a review. Direct pushes to
`main` were refused by a local hook that only works where hooks are switched on and that anyone
could skip with an environment variable. Several people and parallel agent sessions now deliver
into `main`, some of it larger work that takes weeks, and releases are cut by hand from `main`
([ADR-0453](0453-releases-are-cut-by-hand-by-a-code-owner.md)), so `main` must hold only reviewed
code. Which branches exist, who approves what lands, and what enforces it?

## Considered Options

- **A — `main` as the only long-lived branch; topic branches into it; one approval from a listed
  code owner; the server enforces it; no local push guard.**
- **B — A disposable integration branch next to `main` for unreviewed work in progress:** lost
  because resetting it breaks long-running work, and a branch cut from it carries other people's
  unreviewed commits into a pull request.
- **C — A long-lived `develop` branch merged into `main` per release:** lost because it is either
  gated like `main` (a duplicate) or ungated, and then its pull request into `main` is too large
  to review.
- **D — Version branches for maintenance:** lost because idaria is a public preview with no
  maintenance promise for old versions.
- **E — As A with two code-owner approvals:** lost because it doubles the review load for every
  fix, and GitHub cannot exclude the author's own approval without a custom check.

## Decision

Chosen option: **A**, because one list names who approves and who releases, and the rule holds the
same way for every contributor and agent, including fresh clones without hooks.

`main` is the only long-lived branch. Every change starts on a topic branch from `main` and ends in a
squash-merged pull request into it. A larger feature is built on one branch and lands in one pull
request: its draft opens on the first day so CI runs and code owners can follow the work, `main` is
merged into it at least weekly (merged, not rebased, when more than one person works on it), and it
passes the same gates as any other pull request. A pull request into `main` needs one approval from
a code owner listed in the repository's code-owner file; a push after an approval dismisses it, and
the most recent push must be approved by someone other than its pusher. The server's rules on `main`
refuse direct pushes, force pushes and merges without the approval and the required checks, for
admins too; the owner's bypass can merge a pull request past them but cannot push directly. The
local commit guard of ADR-0157 stays. An emergency bypass merge is noted in a changelog fragment.

## Consequences

- 🟢 **Good:** One file names who approves and who releases.
- 🟢 **Good:** One approval keeps small fixes fast, and the reviewer is always a code owner.
- 🔴 **Bad:** A larger feature still ends in a large pull request; the draft from day one spreads the
  review over the work but does not make it smaller.
- 🔴 **Bad:** A direct push to `main` is refused by the server instead of locally, one step later.
- 🔴 **Bad (accepted residual):** The rules are repository settings, not code; anyone with admin
  rights can change them.

## Rules

The rules that implement this decision: [CIP-7](../areas/ci-process.md#cip-7),
[CIP-14](../areas/ci-process.md#cip-14), [DOC-19](../areas/product-docs.md#doc-19).

## Changes

- 2026-12-11, #2979: the approval rules are switched on in the ruleset, the classic branch protection
  is removed, and the owner's bypass can no longer push directly.
