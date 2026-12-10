# 0364 — The operator UI lives in its own repository; the core pins a commit and publishes the image under the unchanged name

- **Date:** 2026-11-30
- **Deciders:** Marcel Wege (owner decision of 2026-11-30)
- **Replaces:** the operator UI as an in-tree app of the core repository

## Context

The operator UI was rebuilt as a separate application, `byte5ai/idaria-admin`, with the same
runtime contract; keeping two UIs is not an option. Every install runs the image
`ghcr.io/byte5ai/idaria-web-ui` as the Compose service `web-ui`, which the updater recreates with a
new tag. A UI build is only correct against the kernel API it was built for; `/health` of both
processes and the updater must agree on one release tag; the desktop app bundles the UI ([ADR-0154](0154-desktop-shell-supervises-the-unmodified-stack-with-bundled-postgres.md));
and the UI should develop at its own pace with its own toolchain. Where does the UI source live,
which version does a user run, and how does a UI change reach an install?

## Considered Options

- **A — Keep the UI in the core repository:** kernel and UI change together, no deploy key; lost
  because the rebuilt app drags its toolchain, tests and Dependabot traffic into the core's slow CI,
  and every UI change stays a core pull request.
- **B — Own repository with its own image name and version line:** fully independent releases;
  lost because a new image name strands existing installs unless every Compose file, Fly app and
  Render blueprint is edited by hand, and nothing would state which UI version fits which kernel.
- **C — Own repository; the core pins an admin commit and builds the UI image from it,** stamped
  with the core version, under the unchanged image name.

## Decision

Chosen option: **C**, the only option that keeps one version of record and the unchanged update
path while the UI lives on its own.

The operator UI source lives in `byte5ai/idaria-admin`, not in this repository. `admin-ui.json`
in the core names one full admin commit: the UI this core commit ships, and the statement that
the UI's API layer matches this kernel. Release CI and the desktop build compile exactly that
commit with the core's version stamp, under the unchanged image name and service, so existing
installs get the new UI as an ordinary update. A pin without a buildable UI fails the release; it is never skipped. A UI change
reaches users only when a core pull request bumps the pin. The stylesheet core serves to plugin UIs
([ADR-0066](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md)) stays a
kernel contract in this repository, generated from a frozen copy of the design tokens as of the
split. Where an earlier record bound both, its kernel half stays here, its UI half moves to the admin
repository.

## Consequences

- 🟢 **Good:** One version of record: the core release tag stamps both images.
- 🟢 **Good:** The update path is unchanged for every existing install.
- 🟢 **Good:** The UI is developed and tested on its own, without slowing the core's CI.
- 🔴 **Bad (accepted residual):** A UI fix merged in the admin repository is not shipped until
  someone bumps the pin, and only a `feat:` or `fix:` merge cuts a release
  ([ADR-0158](0158-tag-only-automated-releases-with-two-phase-publish.md)).
- 🔴 **Bad (accepted residual):** The pin is the only compatibility statement: a kernel API change
  the pinned UI does not follow breaks the UI at release, and no test in this repository exercises
  the UI against the kernel.
- 🔴 **Bad (accepted residual):** The core repository holds no UI source: a full build from source
  checks out the admin repository at the pin (public since 2026-12-01; a deploy key is optional).
  Fork pull requests do not build the pin; a fork's pin is first built by release CI.
- 🔴 **Bad (accepted residual):** The UI's tests and its i18n catalog and literal checks run only in
  the admin repository's CI.
- 🔴 **Bad (accepted residual):** The plugin UI vocabulary is a frozen token copy: palette and
  light/dark still reach plugin UIs, a later token change in the admin repository does not until
  carried over.

## Rules

The rules that implement this decision: [BLD-10](../areas/builder.md#bld-10),
[CIP-1](../areas/ci-process.md#cip-1), [CIP-5](../areas/ci-process.md#cip-5),
[CIP-10](../areas/ci-process.md#cip-10), [DEP-10](../areas/deployment.md#dep-10),
[DSK-1](../areas/desktop.md#dsk-1), [DSK-5](../areas/desktop.md#dsk-5),
[WUI-1](../areas/web-ui.md#wui-1), [WUI-2](../areas/web-ui.md#wui-2),
[WUI-4](../areas/web-ui.md#wui-4).

## Changes
