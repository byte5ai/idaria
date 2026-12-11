# 0453 — Releases are cut by hand by a code owner; a merge to `main` releases nothing

- **Date:** 2026-12-09
- **Deciders:** owner (decision of 2026-12-09), platform engineering
- **Replaces:** the trigger of [ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md),
  a release on every push to `main`

## Context

Until 2026-12-09 every push to `main` ran the release workflow, which cut a release whenever a
`feat` or `fix` commit had landed since the last tag. With several people and parallel agent
sessions landing pull requests, every merge became a release: administrators were offered a new version
in the update check after nearly every merge, and the timing followed whoever merged last. When a
release goes out is a product decision. Who makes it, and how is it triggered without giving up
what ADR-0158 secures: tag only, version from Conventional Commits, notes by construction, no
release pull request, no standing credential, artifacts built in the same run?

## Considered Options

- **A — The existing release workflow, started by hand only; the run itself refuses anyone who is
  not a code owner and any branch other than `main`.**
- **B — Keep releasing on every push to `main`:** nobody has to remember to release, but it lost
  because release timing follows merges.
- **C — A release pull request per version:** lost for the reason ADR-0158 gives: Actions may not
  open pull requests here, so it needs a bot credential or a hand-made pull request per release.
- **D — Code owners push version tags by hand:** lost because the version number and the notes
  move to whoever types the tag, and a person's tag triggers workflows differently from one the
  workflow creates.
- **E — As A, behind a GitHub environment with required reviewers:** lost because every release
  then needs a second click, and the environment is chosen by the workflow file too, so it has
  the same limit as A.

## Decision

Chosen option: **A**, because it moves only the trigger and keeps every other property of the
release pipeline.

A code owner starts a release by running the release workflow on `main`; merging into `main`
releases nothing. Before it computes a version, the run checks that it is on `main` and that the
person who started it is listed as a code owner; otherwise it fails and leaves no tag. Everything
after that is unchanged: the version from the commit types since the last tag, the notes written in
the same run, publication once the images exist, one tag at a time with artifacts in parallel, and
the SDK packages published from the same workflow. Every push to `main` still builds the `edge`
images. The list of who may release is the same code-owner list whose approval lands a pull request
([ADR-0454](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md)).

## Consequences

- 🟢 **Good:** A code owner decides when administrators are offered a new version, and several merged
  changes go out together.
- 🟢 **Good:** Nothing else in the pipeline moves; the run that tags still writes the notes and
  builds the artifacts.
- 🔴 **Bad:** A merged fix reaches nobody until a code owner releases it; someone has to own the
  rhythm.
- 🔴 **Bad (accepted residual):** The check lives in the workflow file. Anyone with write access can
  already run workflow code with this repository's token, so it stops mistakes, not a determined
  writer. Restricting who may create version tags in a tag ruleset would close that and is a
  repository setting outside this record.

## Rules

The rules that implement this decision: [DEP-6](../areas/deployment.md#dep-6),
[DEP-14](../areas/deployment.md#dep-14).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
