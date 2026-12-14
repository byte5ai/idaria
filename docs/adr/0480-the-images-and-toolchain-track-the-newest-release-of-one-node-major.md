# 0480 — The images and the toolchain track the newest release of one Node major

- **Date:** 2026-12-14
- **Deciders:** idaria maintainers
- **Replaces:** exact Node versions written into each Docker base image and bumped by Dependabot

## Context

The kernel's Node version was written down in several places: the version file that CI, nvm and
the agent setup read, the base image of each in-tree Dockerfile, and the package's engine range.
They drifted apart, and every Node patch release, security fixes included, needed a bump in each
of them. Moving to Node 26 raised the question how to keep one version everywhere without making
every image build or every patch release a manual step.

## Considered Options

- **A — Major only, floating image tags:** the version file names the major (`26`), the images
  build on the `node:26` tags, and every build takes that line's newest release.
- **B — Exact version in the version file, passed into every image build as a build argument:**
  one place for the version, but every build command has to pass it, a build without it fails,
  and Dependabot cannot follow a base image built from an argument, so each patch release is a
  manual bump. Lost on both counts.
- **C — Exact versions in each Dockerfile, bumped by Dependabot, with the version file kept by
  hand:** the patch versions drift between the images, CI and development, and every patch
  release opens several bot pull requests. This was the state before.

## Decision

Chosen option: **A**, because it needs no bump for a patch release and no extra step in any build.

The Node version file and the engine range name one major, and the Dockerfiles build on that
major's image tags. The release build always pulls the base image anew, so a release ships the
newest patch of that line. Elsewhere the patch is whatever 26.x is at hand: the newest one a
developer has installed, the one cached on a CI runner, or the base image a local build cached
unless it pulls. A move to the next major changes the version file, the engine range and every base
image in one pull request. The kernel image's build fails when its base image's major is outside
the engine range; the updater image installs no dependencies, so its base image is not checked
and has to be found by searching for the old major.

## Consequences

- 🟢 **Good:** Node patch and security releases reach the next release without anyone acting.
- 🟢 **Good:** plain `docker build` and `docker compose --build` work without build arguments.
- 🟢 **Good:** no bot pull requests for Node patch releases.
- 🔴 **Bad (accepted residual):** builds are not reproducible at the patch level: two builds of
  the same commit can run different Node patch releases of the same major, and a local build that
  does not pull keeps the patch it cached.
- 🔴 **Bad (accepted residual):** the engine range is checked when dependencies are installed, not
  when tests or builds run; a developer who switches Node after installing runs on another major.
- 🔴 **Bad (accepted residual):** nothing checks the updater image's base major; a missed one ships
  the updater on the old major until the next bump.

## Rules

The rules that implement this decision: [DEP-16](../areas/deployment.md#dep-16).
