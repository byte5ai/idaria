# 0437 — `main` lands without "up to date" via REST squash merge; the merge queue is off

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** owner (decision of 2026-12-08), platform engineering
- **Supersedes:** [ADR-0381](0381-main-lands-through-a-merge-queue.md)

## Context and Problem Statement

ADR-0381 prepared GitHub's merge queue for `main`, and on 2026-12-08 the queue was switched
on. Adding a pull request to the queue is possible only through GraphQL (`gh pr merge --auto`,
the `enqueuePullRequest` mutation); the REST API has no equivalent. On that day many parallel
agent sessions shared one GitHub account, and the account kept running into GitHub's secondary
GraphQL rate limit. Enqueuing failed for hours: no pull request entered the queue while more
than twenty finished pull requests waited, so nothing landed. How do pull requests get onto
`main` when the only dependable API quota is REST?

## Decision Drivers

- Landing must not depend on GraphQL: the quota is shared by every session of the account and
  the secondary limit cannot be planned for.
- No rebase-and-rerun loop per merge (the problem ADR-0381 set out to solve stays solved).
- The five required checks keep their names and nobody merges around them.
- A broken `main` is noticed and repaired quickly, because every `feat`/`fix` on `main` is
  released (ADR-0370, ADR-0372).

## Considered Options

- **A — No queue, required checks not strict, serial squash merge over REST by one
  coordinating session.**
- **B — Keep the merge queue (ADR-0381) and enqueue through GraphQL.** What failed on
  2026-12-08.
- **C — No queue, `strict` on again.** The state before ADR-0381: every merge puts every other
  pull request behind and costs another full CI run.

## Decision Outcome

Chosen option: **A**, because it is the only one that lands with REST quota alone and without
a CI run per merge. It is option B of ADR-0381, which that record rejected; the owner accepts
its risk (below) in exchange for a landing path that works.

- **The merge queue is off.** The ruleset "Protect Main" (id 16221541) has no `merge_queue`
  rule.
- **Required status checks are not strict.** A branch does not have to be up to date with
  `main`: `strict: false` in the classic branch protection and
  `strict_required_status_checks_policy: false` in the ruleset.
- **What stays.** The five required checks (`middleware`, `schema`, `desktop` and the two
  `audit` legs), `enforce_admins`, and the pull request requirement are unchanged.
- **One coordinating session lands, serially, over REST:**

  ```bash
  gh api -X PUT repos/byte5ai/idaria/pulls/<n>/merge -f merge_method=squash -f sha=<head>
  ```

  - `sha` is the head-SHA guard: the merge is refused when the branch moved after the checks
    were read.
  - A pull request lands only when the required checks are green on its current head.
  - Never when `mergeable_state` is `dirty` or `blocked`.
  - `update-branch` is never run: a pull request that conflicts goes back to its author, one
    that is merely behind lands as it is.
  - About 30 seconds pass between two merges.
- **Watching `main`.** After each batch the coordinating session checks the `push` runs on
  `main`. When `main` turns red, landing stops at once and a fix pull request goes first.
- **Carried over from ADR-0381.** The squash subject is the pull request title
  (`squash_merge_commit_title: PR_TITLE`, ADR-0158). The `merge_group` trigger, the `scope`
  answer for merge groups and the `admin-ui-pin` guard stay in `ci.yml` and its tests; they
  do nothing while no queue exists. Fork pull requests are landed only after review.
- **Way back.** Strict is re-enabled with
  `gh api -X PATCH repos/byte5ai/idaria/branches/main/protection/required_status_checks -F strict=true`
  plus `strict_required_status_checks_policy: true` in the ruleset. Adding a `merge_queue`
  rule again needs a new ADR.

### Consequences

- 🟢 **Good:** Landing needs REST quota only, so it keeps working while GraphQL is limited.
- 🟢 **Good:** Landing is fast: no update round, no queue run, one merge about every 30
  seconds.
- 🔴 **Bad (accepted residual risk):** Two pull requests that are each green can break `main`
  together (a semantic conflict), and a `feat`/`fix` among them is released before anyone
  notices. Mitigation: `main` CI is watched after each batch; on red, landing stops and a fix
  pull request goes first.
- 🔴 **Bad:** The guards are procedure of the coordinating session, not enforced by GitHub.
  A second session that merges on its own weakens the serial order.
- ⚪ **Neutral:** The merge-group code paths of ADR-0381 stay in the repository unused.

## Pros and Cons of the Options

### A — REST squash merge, not strict, no queue

- 🟢 REST only; no run per merge; nothing to operate.
- 🔴 Untested combinations can reach `main` and a release.

### B — Merge queue, enqueued through GraphQL

- 🟢 Tested as landed, batching (ADR-0381).
- 🔴 Enqueuing has no REST path; with a shared account it stalled for hours.

### C — `strict` on, no queue

- 🟢 Each pull request is tested on top of the current `main`.
- 🔴 About two CI runs per pull request and an update loop that needs someone watching.

## More Information

- [ADR-0381](0381-main-lands-through-a-merge-queue.md) — superseded by this record.
- [ADR-0380](0380-changelog-entries-are-fragments-folded-by-hand.md) — changelog fragments;
  they keep parallel pull requests free of changelog conflicts, which this rule relies on.
- [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md),
  [ADR-0370](0370-releases-are-tagged-one-at-a-time-and-built-in-parallel.md),
  [ADR-0372](0372-a-release-is-published-with-its-images-desktop-installers-on-request.md) —
  release path: what lands on `main` ships.
- Fragments `docs/changelog.d/2026-12-08-merge-queue-enabled.md` (the switch itself, #2633)
  and `docs/changelog.d/2026-12-08-adr-0437-landing-without-queue.md`.
- AGENTS.md, "PR-Regeln" → "Landen"; CONTRIBUTING.md, "Merge".
