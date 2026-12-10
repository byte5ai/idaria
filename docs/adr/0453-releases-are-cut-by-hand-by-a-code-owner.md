# 0453 — Releases are cut by hand by a code owner; a merge to `main` releases nothing

## Status

Accepted

- **Date:** 2026-12-09
- **Deciders:** owner (decision of 2026-12-09), platform engineering
- **Supersedes:** [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md) in part
  (the trigger: "on each push to `main`")

## Context and Problem Statement

Under ADR-0158, `auto-release.yml` runs on every push to `main` and cuts a release whenever a
`feat` or `fix` commit landed since the last tag. With several people and parallel agent
sessions landing pull requests, that turns every merge into a release: operators see a new
version in the update check (it takes the highest published release, ADR-0372), byte5's own
instance is offered it, and the timing of a release follows whoever merged last rather than
anyone's decision. When a release goes out is a product decision. Who makes it, and how is it
triggered without giving up what ADR-0158 gets right?

## Decision Drivers

- A release is a decision, not a side effect of a merge.
- Keep what ADR-0158, ADR-0370, ADR-0372 and ADR-0405 secure: tag-only, version computed from
  Conventional Commits, changelog by construction, no release PR, no standing credential,
  artifacts built in the same run.
- Merging stays cheap and does not wait for a release.
- The npm trusted publishers are bound to the workflow file name `auto-release.yml`.
- GitHub lets everyone with write access dispatch a workflow.

## Considered Options

- **A — The existing workflow on `workflow_dispatch` only; the run itself refuses anyone not
  listed in `.github/CODEOWNERS` and any ref other than `main`.**
- **B — Keep releasing on every push to `main` (ADR-0158 unchanged).**
- **C — A release PR per version (release-please style).**
- **D — Maintainers push `vX.Y.Z` tags by hand; a tag push triggers the build.**
- **E — Option A, gated by a GitHub environment with required reviewers instead of the in-run
  check.**

## Decision Outcome

Chosen option: **A**, because it moves only the trigger and keeps every other property of the
release pipeline as it is.

- **Trigger.** `auto-release.yml` has `on: workflow_dispatch` and nothing else. A code owner runs
  it on `main`: `gh workflow run auto-release.yml --ref main`, or "Run workflow" in the Actions
  tab. Merging into `main` releases nothing.
- **Who.** The first step of the `release` job fails the run unless `GITHUB_REF` is
  `refs/heads/main` and `github.actor` appears as an `@login` in `.github/CODEOWNERS`
  (case-insensitive). The check runs before the version is computed, so a refused run leaves
  no tag.
- **Unchanged.** Version computation from the commits since the last tag (`fix` → patch,
  `feat` → minor, breaking → minor while the major is 0, anything else → no release), the
  changelog written in the same job, draft-then-publish when the images are pushed
  (ADR-0372), one tag at a time with artifacts in parallel (ADR-0370), SDK publishing to npm
  (ADR-0405). The file keeps its name because npm trusts the file name.
- **Also unchanged.** Every push to `main` still builds `:edge` and `:sha-<short>` images
  (`release.yml`) and runs the evals that are bound to `main`.

### Consequences

- 🟢 **Good:** A code owner decides when operators are offered a new version; several merged
  changes go out together.
- 🟢 **Good:** Nothing else in the pipeline moves; the run that tags is still the run that writes
  the changelog and builds the artifacts.
- 🔴 **Bad:** A merged fix reaches no one until a code owner releases it. Someone has to own
  the rhythm.
- 🔴 **Bad, accepted:** The check lives in the workflow file of the dispatched ref. Anyone with
  write access can already run arbitrary workflow code with this repository's token, so the
  check stops mistakes, not a determined writer. Restricting who may create `v*` tags in a tag
  ruleset would close that and is a repository setting, not part of this record.
- ⚪ **Neutral:** The list of people who may release is `.github/CODEOWNERS`, the same list whose
  approval lands a pull request (ADR-0454). One file to keep current.

## Pros and Cons of the Options

### A — Dispatch only, guarded in-run by CODEOWNERS

- 🟢 Smallest change; every downstream job and the npm trusted publishers stay as they are.
- 🔴 The guard is code in the workflow, not a platform setting.

### B — Release on every push

- 🟢 No one has to remember to release.
- 🔴 Release timing follows merges; operators are offered every merged `feat` or `fix`.

### C — Release PR

- 🟢 A reviewable artifact per release.
- 🔴 ADR-0158 rejected it: the organisation does not let Actions open pull requests, and it
  would need a bot credential or a hand-made PR per release.

### D — Hand-pushed tags

- 🟢 The tag is the decision, plainly.
- 🔴 The version number and the changelog move to whoever types the tag; a tag created by a
  person also triggers workflows, unlike one created with `GITHUB_TOKEN`, which changes how the
  in-run artifact jobs are wired (ADR-0158, `release.yml`).

### E — Environment with required reviewers

- 🟢 A platform setting asks a named reviewer before the job runs.
- 🔴 Every release then needs a second click by a reviewer, and the environment is also chosen by
  the workflow file, so it has the same limit as A.

## More Information

- `.github/workflows/auto-release.yml` (trigger and guard), `.github/CODEOWNERS`,
  `CONTRIBUTING.md` ("Releases & changelog"), `AGENTS.md` ("PR-Regeln").
- [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md),
  [ADR-0370](0370-releases-are-tagged-one-at-a-time-and-built-in-parallel.md),
  [ADR-0372](0372-a-release-is-published-with-its-images-desktop-installers-on-request.md),
  [ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md),
  [ADR-0454](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md).
