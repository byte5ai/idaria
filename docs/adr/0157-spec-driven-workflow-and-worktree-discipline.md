# 0157 — Non-trivial work starts from a spec in `specs/`; every commit comes from a worktree and reaches `main` through a squash-merged PR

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

- **A — Spec-driven workflow with specs in the repository; worktree-only commits and pull-request-only
  `main`, enforced by local hooks and branch protection.**
- **B — Issues and pull request descriptions only, no specs in the repository:** less ceremony, but
  it lost because normative text scatters over issue comments and cannot be cited by a test or an ADR.
- **C — Free use of the main clone and feature branches, by convention:** nothing to install, but it
  lost because branch attribution is unreliable in a clone several sessions share.

## Decision

Chosen option: **A**, because intent is reviewed before code, the normative text stays next to the
code it binds, parallel sessions cannot corrupt each other's branches, and every commit on `main` is
a reviewed, squashed pull request.

A non-trivial feature goes spec → plan → tasks → implement, in independently testable slices, with
spec-kit scaffolding; the project constitution is the checklist for plans and pull requests. A
feature's spec lives in `specs/<number>-<slug>/` and says what the feature must satisfy and how it
is accepted. Since [ADR-0451](0451-adrs-record-decisions-area-specs-hold-the-rules.md) an ADR records
one decision and the area specs in `docs/areas/` hold the rules; a change without its documentation
update is not finished. The main clone never receives commits: every change is made in a git
worktree, and a local hook refuses a commit from the main tree, with explicit bypasses; the server's
rules on `main` refuse a direct push
([ADR-0454](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md)). `main` is reached only through pull requests with Conventional Commit titles,
squash-merged with the title as subject and approved by a code owner other than the author, without
`Co-Authored-By` trailers for AI agents. Orchestration scripts never push or merge on their own;
opening or merging a pull request is an explicit step of a top-level session.

## Consequences

- 🟢 **Good:** Large changes have a reviewed text that ADRs and tests can cite, and a session whose
  `HEAD` was moved by another cannot commit by accident.
- 🔴 **Bad (accepted residual):** The commit hook is local and opt-in; a clone that never ran the
  setup script is held only by the server's rules on `main`.
- 🔴 **Bad (accepted residual):** The constitution has drifted since 2026-05-21 (an old Node
  version, a retired plugin monorepo, an i18n rule the operator UI's rules override) and still binds
  as written until someone bumps its version.
- 🔴 **Bad:** Spec directories mix normative text with dated handoff notes, and two specs share the
  number `005`.
- ⚪ **Neutral:** Each worktree has its own dependencies and build output; its first build costs
  full time.

## Rules

The rules that implement this decision: [CIP-7](../areas/ci-process.md#cip-7),
[DOC-23](../areas/product-docs.md#doc-23).

## Changes

- 2026-12-09, #2749: the local pre-push guard is gone; the server's rules on `main` refuse a direct
  push (ADR-0454).
