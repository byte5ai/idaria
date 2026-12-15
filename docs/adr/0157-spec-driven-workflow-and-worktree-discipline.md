# 0157 — Every commit comes from a worktree and reaches `main` through a squash-merged PR; the rules live in the area specs

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded from the constitution ratified 2026-05-21 and the
  engineering standards decided 2026-05-17)
- **Replaces:** —

## Context

The repository is developed by a small team together with many coding agents, often several
sessions in parallel on one machine. A larger feature needs a written target that can be reviewed
before code exists. In a shared clone a parallel session can switch `HEAD`, so a commit made there
has unreliable branch attribution. Releases are derived from commit subjects
([ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md)), so commit hygiene is
load-bearing. How does a non-trivial change start, where does its normative text live, and how does
a change travel from an editor to `main`?

## Considered Options

- **A — Normative text in the area specs and ADRs, larger work starting from an issue; worktree-only
  commits and pull-request-only `main`, enforced by local hooks and branch protection.**
- **B — Spec-driven workflow with feature specs in the repository:** spec → plan → tasks → implement
  with spec-kit scaffolding, one folder per feature, a project constitution as the checklist for plans
  and pull requests. Chosen until 2026-12-15; it lost because the rules moved into the area specs
  ([ADR-0451](0451-adrs-record-decisions-area-specs-hold-the-rules.md)), the feature specs mixed
  normative text with dated handoff notes and went stale, two of them shared a number, and the
  constitution had drifted (an old Node version, a retired plugin monorepo) while still binding as
  written.
- **C — Issues and pull request descriptions only, no rules in the repository:** less ceremony, but
  it lost because normative text scatters over issue comments and cannot be cited by a test or an ADR.
- **D — Free use of the main clone and feature branches, by convention:** nothing to install, but it
  lost because branch attribution is unreliable in a clone several sessions share.

## Decision

Chosen option: **A**, because the rules stay in one place next to the decisions they implement,
parallel sessions cannot corrupt each other's branches, and every commit on `main` is a reviewed,
squashed pull request.

An ADR records one decision and the area specs hold the rules
([ADR-0451](0451-adrs-record-decisions-area-specs-hold-the-rules.md)); a change without its
documentation update is not finished. A larger feature starts from an issue that states what it must
satisfy and lands in independently testable slices, each pull request carrying its rule changes. The
main clone never receives commits: every change is made in a git worktree, and a local hook refuses a
commit from the main tree, with explicit bypasses; the server's rules on `main` refuse a direct push
([ADR-0454](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md)). `main` is reached only through pull requests with Conventional Commit titles,
squash-merged with the title as subject and approved by a code owner other than the author, without
`Co-Authored-By` trailers for AI agents. Orchestration scripts never push or merge on their own;
opening or merging a pull request is an explicit step of a top-level session.

## Consequences

- 🟢 **Good:** One place for rules that tests and ADRs can cite, and a session whose `HEAD` was moved
  by another cannot commit by accident.
- 🔴 **Bad (accepted residual):** The commit hook is local and opt-in; a clone that never activated it
  is held only by the server's rules on `main`.
- 🔴 **Bad (accepted residual):** Detail that only a feature spec held (data models, contracts,
  acceptance criteria) is now only in git history; a code comment that names a feature spec points
  there.
- ⚪ **Neutral:** Each worktree has its own dependencies and build output; its first build costs
  full time.

## Rules

The rules that implement this decision: [CIP-7](../areas/ci-process.md#cip-7),
[DOC-23](../areas/product-docs.md#doc-23).

## Changes

- 2026-12-09, #2749: the local pre-push guard is gone; the server's rules on `main` refuse a direct
  push (ADR-0454).
- 2026-12-15, #PR_NUMBER: the feature specs, the spec-kit scaffolding and the constitution are removed;
  the spec-driven workflow moved to the considered options (B).
