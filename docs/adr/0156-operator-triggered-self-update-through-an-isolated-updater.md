# 0156 — Self-update is notify-only by default; applying one is an opt-in sidecar, gated on the new version's health

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (issue #432, Fly engine #696)
- **Replaces:** —

## Context

A self-hosted install has to learn that a newer release exists, and issue #432 asked for a way to
apply it from the admin UI where the administrator wants that. Replacing running containers needs the
Docker Engine API, and access to it is equivalent to root on the host, while the kernel runs
plugin code in-process. No self-host may acquire that capability by accident, a failed update must
leave a running instance, an update must be an attributable administrator action, and Compose and Fly
may differ in mechanism but not in the rules.

Who is allowed to replace the stack, how is that capability kept away from application containers,
and what happens when the new version does not come up?

## Considered Options

- **A — Notify-only by default; an opt-in updater sidecar behind a socket proxy on a separate
  internal network; health-gated with rollback.**
- **B — Mount the Docker socket into the kernel container:** no sidecar; lost because every in-process
  plugin would be host root.
- **C — An unattended auto-updater (Watchtower style):** always current; lost because there is no
  administrator decision, no audit entry, and pre-1.0 releases may need manual migration steps.
- **D — Notify only; the administrator always updates by hand:** no control plane at all; lost as the
  only path because it leaves the one-click path the issue asked for unbuilt. It remains the default.

## Decision

Chosen option: **A**, because the capability to replace containers is isolated and explicit, and a
failed update ends on a running instance.

Every install shows the running version, the latest release and its platform on the admin update
page; without an updater the page gives instructions. Applying updates is the opt-in update
overlay: an updater service and a Docker socket proxy. Reachability is the boundary: only the proxy
mounts the socket, and it sits on an internal network whose only other member is the updater; the
proxy's flags narrow what a compromised updater can do, they are not a sandbox. The updater needs a
shared bearer token, accepts release tags only (`vX.Y.Z`) and never touches the database, itself or
the proxy. `POST /api/v1/admin/update` requires a session and the exact target tag retyped, refuses
without an audit store, and answers `202` at once because the update recreates the container that
serves it. The updater pulls every image before stopping anything, pins the version, recreates each
service with only its image changed, and waits for `/health` to report the new version; on any
failure it restores the pin and the previous containers. The same ordering, gate and rollback serve
a Docker engine and a Fly engine. The desktop app updates itself (ADR 0152).

## Consequences

- 🟢 **Good:** The default stack has no component that can replace containers.
- 🟢 **Good:** A mistyped tag or a registry outage is found while the old stack is still up, and a
  version that never reports healthy is rolled back.
- 🔴 **Bad (accepted residual):** With the overlay on, the updater is host-root-equivalent, and
  anything that controls the kernel process (in-process plugins included) holds its token and
  can start an update to any release tag, an older one included.
- 🔴 **Bad (accepted residual):** Rollback does not undo schema migrations; they are forward-only
  and applied at boot, so a rolled-back image can meet a migrated database. Administrators snapshot the
  Postgres volume before a major bump.
- 🔴 **Bad (accepted residual):** The Fly engine cannot persist the pin: a later `fly deploy` from
  the administrator's local configuration overrides it.
- 🔴 **Bad (accepted residual):** A new version that needs a new boot secret fails the gate and
  rolls back; this is the common failure case.

## Rules

The rules that implement this decision: [DEP-4](../areas/deployment.md#dep-4),
[DEP-5](../areas/deployment.md#dep-5), [DEP-13](../areas/deployment.md#dep-13).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
