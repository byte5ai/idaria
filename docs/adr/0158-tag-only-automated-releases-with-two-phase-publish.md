# 0158 — Releases are tagged from Conventional Commits and published with their images; desktop installers are built on request

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; publication with the images and installers on request: Marcel Wege
  (owner decision, 2026-12-03), platform engineering
- **Replaces:** —

## Context

idaria releases often (144 releases in four months). A release has channels that
must agree: the GitHub Release with its notes, the container images, and the desktop installers
with their update feed. Servers install images; desktop installs follow GitHub's latest flag.
GitHub Actions may not open pull requests here, and `main` requires a pull request even for admins.
How is a release's number decided, where are its notes, and when is it offered to servers and to
desktop apps?

## Considered Options

- **A — Tags computed from Conventional Commits, built in the same run, published once the images
  exist; the latest flag follows desktop installers built on request.**
- **B — A release pull request per version:** lost because Actions may not open one, a bot would
  be a standing credential, and it is a manual step per version.
- **C — Hand-written tags:** lost because they make the number and the notes optional.
- **D — Publish and flag latest at once:** lost because every desktop install gets a 404 on its
  update feed until installers exist (#928).
- **E — Draft until the macOS feed is attached, installers with every release:** in force until
  2026-12-03; lost because macOS builds set the pace of every server update and held two
  macOS runners per release for installers few need.
- **F — As A, but installers with every release after publication:** lost for the same runner cost.
- **G — A release on every push to `main`:** in force until 2026-12-09; lost because release timing
  followed merges ([ADR-0453](0453-releases-are-cut-by-hand-by-a-code-owner.md)).

## Decision

Chosen option: **A**: no hand-written number or notes, no standing credential, servers updated once
the images exist, and no desktop install pointed at a release without its feed.

A code owner starts a release by hand (ADR-0453). The release workflow then reads the commit types
since the last tag: `fix:` gives a patch, `feat:` a minor, a breaking change a minor while the major
is 0, anything else nothing; the squash subject is the pull request title, so its type decides. The
tag is the version of record. The same job writes the notes; GitHub Releases are the changelog's
source of truth. The release is published, without the latest flag, once its images are pushed;
servers take the highest published version from the release list. The latest flag belongs to the
desktop installers, built on request for a published release. The SDK packages go to npm from the
same workflow ([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)).

## Consequences

- 🟢 **Good:** A release reaches servers about 15 minutes after it is started, with no macOS runner.
- 🔴 **Bad (accepted residual):** A wrong commit type releases too much or nothing; `chore`, `docs`,
  `test` and `ci` never appear in release notes.
- 🔴 **Bad (accepted residual):** The latest gate is macOS-only: a red Windows leg still flags
  latest, so the Windows feed can be missing on the release flagged latest.
- 🔴 **Bad (accepted residual):** A release whose image leg failed stays a draft; its commits are in
  no published notes until someone acts on the red run.
- 🔴 **Bad (accepted residual):** Desktop apps update only when someone asks for a build; the
  "Latest" badge names the last release with installers.
- 🔴 **Bad (accepted residual):** A kernel older than the release-list rule reads the latest flag
  and is offered only releases with installers until one update moves it.
- 🔴 **Bad (accepted residual):** Desktop protection holds while the desktop version is plain
  semver; a prerelease scheme would make electron-updater offer releases without installers.
- 🔴 **Bad (accepted residual):** More than 30 releases between two update checks could hide a
  higher version.
- 🔴 **Bad (accepted residual):** The changelog file lags until someone folds the fragments in.

## Rules

The rules that implement this decision: [CIP-11](../areas/ci-process.md#cip-11),
[CIP-12](../areas/ci-process.md#cip-12), [DEP-4](../areas/deployment.md#dep-4),
[DEP-6](../areas/deployment.md#dep-6), [DEP-7](../areas/deployment.md#dep-7),
[DEP-15](../areas/deployment.md#dep-15), [DSK-6](../areas/desktop.md#dsk-6).

## Changes

- 2026-12-09, #2749: a code owner starts each release by hand (ADR-0453).
