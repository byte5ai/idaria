# 0437 — `main` lands without "up to date" via REST squash merge; the merge queue is off

- **Date:** 2026-12-08
- **Deciders:** owner (decision of 2026-12-08), platform engineering
- **Replaces:** the merge queue of ADR 0381

## Context

`main` required branches to be up to date (`strict`), so every merge put every other pull request
behind and cost another full CI run. ADR 0381 replaced that with GitHub's merge queue, switched on
2026-12-08. Enqueuing is possible only through GraphQL; the REST API has no equivalent. That day many
parallel agent sessions shared one GitHub account and kept hitting GitHub's secondary GraphQL rate
limit: enqueuing failed for hours while more than twenty finished pull requests waited. Every
`feat`/`fix` on `main` is released at once, so a broken `main` must be noticed and repaired
quickly. How do pull requests get onto `main` when the only dependable API quota is REST?

## Considered Options

- **A — No queue, required checks not strict, serial squash merge over REST by one coordinating
  session.**
- **B — Keep the merge queue and enqueue through GraphQL:** tests what lands together, but it lost
  because enqueuing has no REST path and stalled for hours with a shared account.
- **C — No queue, `strict` on again:** each pull request is tested on top of the current `main`, but
  it lost because it costs about two CI runs per pull request and an update loop someone must watch.
- **D — A self-hosted merge bot (bors-style):** considered and rejected by ADR 0381, the queue's
  idea with a service to run and a credential to keep.

## Decision

Chosen option: **A**, because it is the only one that lands with REST quota alone and without a CI
run per merge. ADR 0381 rejected it for its risk; the owner accepts that risk (below) in exchange for
a landing path that works.

The merge queue is off and the required checks are not strict: a pull request need not be up to
date with `main`. The five required checks and the pull request requirement stay and bind admins too;
the squash subject is the pull request title. One coordinating session lands, serially, over REST,
passing the head SHA as a guard: only with the required checks green on the current head, never when
GitHub reports the pull request as dirty or blocked, never by updating the branch (a conflicting
pull request goes back to its author; one merely behind lands as it is), about 30 seconds apart.
After each batch it checks the runs on `main`; when `main` turns red, landing stops and a fix goes
first. Fork pull requests land only after review. The way back is switching `strict` on again;
adding a queue again is a change of this decision.

## Consequences

- 🟢 **Good:** Landing needs REST quota only, so it keeps working while GraphQL is limited, and it is
  fast: no update round, no queue run.
- 🔴 **Bad (accepted residual):** Two pull requests that are each green can break `main` together,
  and a `feat`/`fix` among them is released before anyone notices. Mitigation: `main` is watched
  after each batch; on red, landing stops and a fix goes first.
- 🔴 **Bad (accepted residual):** The guards are procedure of the coordinating session, not enforced
  by GitHub; a second session that merges on its own weakens the serial order.
- ⚪ **Neutral:** The queue's code paths in CI stay in the repository, unused while no queue exists.

## Rules

The rules that implement this decision: [CIP-12](../areas/ci-process.md#cip-12).

## Changes
