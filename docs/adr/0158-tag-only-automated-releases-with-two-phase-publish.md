# 0158 — Releases are tagged from Conventional Commits and published with their images and the latest flag

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; publication with the images and installers on request: Marcel Wege
  (owner decision, 2026-12-03), platform engineering; latest flag with publication: the repository
  owner (2026-12-11, ADR-0481)
- **Replaces:** —

## Context

idaria releases often (144 releases in four months). A release has channels that
must agree: the GitHub Release with its notes and the container images. Servers install images.
GitHub Actions may not open pull requests here, and `main` requires a pull request even for admins.
How is a release's number decided, where are its notes, and when is it offered to servers?

## Considered Options

- **A — Tags computed from Conventional Commits, built in the same run, published once the images
  exist; the latest flag goes to the highest published release, best effort.**
- **B — A release pull request per version:** lost because Actions may not open one, a bot would
  be a standing credential, and it is a manual step per version.
- **C — Hand-written tags:** lost because they make the number and the notes optional.
- **D — Flag the release a run publishes as latest:** lost because releases can publish out of
  order (ADR-0370), which would move the flag back to an older version.
- **E — Draft until the macOS feed is attached, installers with every release:** in force until
  2026-12-03; lost because macOS builds set the pace of every server update and held two
  macOS runners per release for installers few need.
- **F — As A, but installers with every release after publication:** lost for the same runner cost.
- **G — A release on every push to `main`:** in force until 2026-12-09; lost because release timing
  followed merges ([ADR-0453](0453-releases-are-cut-by-hand-by-a-code-owner.md)).
- **H — Publish without the latest flag; the flag follows desktop installers built on request:** in
  force until 2026-12-11; lost because the desktop app was dropped
  ([ADR-0481](0481-idaria-ships-as-a-server-only.md)), so no update feed depends on the flag.
- **I — Changelog fragments folded into a file (ADR-0380):** until 2026-12-15; lost because no
  release note used them.

## Decision

Chosen option: **A**: no hand-written number or notes, no standing credential, servers updated once
the images exist, and a latest flag that names the newest release when its write succeeds.

A code owner starts a release by hand (ADR-0453). The release workflow then reads the commit types
since the last tag: `fix:` gives a patch, `feat:` a minor, a breaking change a minor while the major
is 0, anything else nothing; the squash subject is the pull request title, so its type decides. The
tag is the version of record. The same job writes the notes; GitHub Releases are the changelog's
source of truth. The release is published once its images are pushed, and the latest flag then goes
to the highest published version, best effort: a failed write leaves it on an older release until the
next release or a manual repair, and the release still counts as published; servers take the highest published version from the release list.
The SDK packages go to npm from the same workflow
([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)).

## Consequences

- 🟢 **Good:** A release reaches servers about 15 minutes after it is started, with no macOS runner.
- 🔴 **Bad (accepted residual):** A wrong commit type releases too much or nothing; `chore`, `docs`,
  `test` and `ci` never appear in release notes.
- 🔴 **Bad (accepted residual):** A release whose image leg failed stays a draft; its commits are in
  no published notes until someone acts on the red run.
- 🔴 **Bad (accepted residual):** More than 30 releases between two update checks could hide a
  higher version.
- 🔴 **Bad (accepted residual):** Release notes are only as good as pull request titles.

## Rules

The rules that implement this decision: [CIP-11](../areas/ci-process.md#cip-11),
[CIP-12](../areas/ci-process.md#cip-12), [DEP-4](../areas/deployment.md#dep-4),
[DEP-6](../areas/deployment.md#dep-6), [DEP-7](../areas/deployment.md#dep-7),
[DEP-15](../areas/deployment.md#dep-15).

## Changes

- 2026-12-09, #2749: a code owner starts each release by hand (ADR-0453).
- 2026-12-11, #2982: the desktop app was dropped (ADR-0481); the latest flag now goes to the highest
  published release, best effort, and the desktop residuals went with the app.
- 2026-12-15: fragments dropped (option I).
