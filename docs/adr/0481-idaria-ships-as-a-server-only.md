# 0481 — idaria ships as a server only; the desktop app is discontinued

- **Date:** 2026-12-11
- **Deciders:** the repository owner
- **Replaces:** the desktop app (ADR 0152, 0153, 0154) and the latest-flag rule of ADR 0158 that served it

## Context

Since 2026-11 idaria shipped two products from one kernel: the server (container images for Compose,
Fly and Render) and a desktop app that ran the same kernel and operator UI on Electron's embedded
Node with a bundled PostgreSQL. The desktop app was built per architecture on request and updated
itself from GitHub Releases. In practice it had almost no users: recent releases show five or six
installer downloads each, about what the release pipeline's own smoke test fetches. It still cost a
second Node major for the kernel, an Intel macOS build that upstream libraries stopped supporting, a
setup-token exemption and an MCP OAuth exception for its loopback kernel, a reserved GitHub latest
flag, and its own CI job and audit leg. Should idaria keep shipping a desktop app?

## Considered Options

- **A — Server only:** drop the desktop app, its build and release steps, and every kernel path that
  existed only for it.
- **B — Keep the desktop app, stop building it by default:** lost because the kernel would still carry
  its exemptions and its second Node major, and an app nobody builds goes stale while still claiming
  to be supported.
- **C — Keep it as is:** lost because its cost (Node and dependency upgrades held back by Electron's
  runtime and by unsupported platforms, security exceptions, release coupling) is paid on every change
  for almost no users.

## Decision

Chosen option: **A**, because the cost of the desktop app lands on every change and its value on
almost nobody.

idaria is a server. It runs from the published images on any container host, or from source for
development; a single machine runs it with Compose. There is no installer, no bundled database and no
self-updating app. The kernel knows no desktop mode: the first-admin wizard always asks for the
setup token (an env seed of the first admin still needs none), and an MCP OAuth flow started from a
session never completes in a browser without a signed-in session. A release is published with its
images; the release workflow then moves GitHub's latest flag to the highest published version, on a
best-effort basis that never blocks the release.
Features that were built for the desktop but serve any server stay: SCRAM-only database
connections, the filesystem attachment store, a configurable model directory for the local embedding
adapter, mDNS advertising and a loopback-only listener.

## Consequences

- 🟢 **Good:** One Node major runs the kernel everywhere, and upgrades follow the server's needs only.
- 🟢 **Good:** Two security exceptions are gone; the setup and OAuth rules have no special case.
- 🟢 **Good:** Releases are simpler: one artifact type, and the latest flag means the newest release.
- 🔴 **Bad (accepted residual):** Desktop apps installed before this decision stop updating. They find
  no update feed on newer releases, keep running their version, and after repeated failed checks point
  their user to the releases page, which offers no installer. Their users move to a server install.
- 🔴 **Bad (accepted residual):** Someone who wants idaria on a laptop without Docker runs it from
  source; there is no one-click path.
- 🔴 **Bad (accepted residual):** If moving the latest flag fails, or several releases publish at
  the same moment, the flag can stay on an older release until the next release or a manual fix.
  Servers are not affected: their update check reads the release list, not the flag.

## Rules

The rules that implement this decision: [DEP-4](../areas/deployment.md#dep-4),
[DEP-6](../areas/deployment.md#dep-6), [DEP-13](../areas/deployment.md#dep-13), [AUT-36](../areas/auth-sessions.md#aut-36),
[MCP-23](../areas/mcp-oauth.md#mcp-23), [CIP-1](../areas/ci-process.md#cip-1),
[CIP-12](../areas/ci-process.md#cip-12).

## Changes
