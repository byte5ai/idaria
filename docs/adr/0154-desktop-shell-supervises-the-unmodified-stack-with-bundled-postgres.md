# 0154 — The desktop app is an Electron shell that supervises the unmodified kernel and web UI on a bundled PostgreSQL

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers
- **Replaces:** the first embedded database on PGlite

## Context

idaria's server install needs Docker, a Postgres with pgvector and two master keys. The desktop
app is the native, no-Docker way to run the full stack locally: an installer for macOS, Windows
and Linux with nothing to install first, not even Node. There must be no desktop fork of the
kernel, its migrations or the web UI; the kernel's real query load and connection pools must work;
and a single-user machine needs different defaults from a server on a LAN.

Is the desktop app a second implementation of idaria or the same kernel and UI in a different
wrapper, and what does it use as its database?

## Considered Options

- **A — Electron shell supervising the built kernel and web UI as child processes on a bundled
  native PostgreSQL 17 with pgvector.**
- **B — The same shell on PGlite (Postgres compiled to WASM) behind a socket adapter:** small, no
  native binaries; tried first and lost because the WASM engine crashed under the kernel's query
  load and the adapter serves one connection.
- **C — A desktop wrapper that drives Docker Desktop:** identical to the server stack; lost because
  Docker is exactly the prerequisite the installer exists to remove.
- **D — Kernel and UI compiled into the Electron main process on SQLite:** one process; lost because
  it needs a second storage backend and a fork of every migration.

## Decision

Chosen option: **A**, because it is one codebase on a real database: every kernel and UI change
reaches the desktop without porting, with full SQL compatibility and real pooling.

The shell supervises, it never reimplements: it starts the embedded database, then the kernel, then
the web UI, all ordinary builds shipped unpacked in the installer; the web UI is built from the
idaria Admin commit the kernel pins ([ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md)).
The children run on Electron's own embedded Node, so no separate Node is installed; servers, CI and
development run the kernel on Node 26. The kernel connects to the bundled PostgreSQL through its
normal database URL and runs all existing migrations. The shell tells the kernel how it runs
through environment it sets last, so an inherited value cannot override it, and changes defaults
only where a single machine demands it (the kernel's mDNS advertiser is off unless the user set
it). One start, restart or stop runs at a time; quit waits until the database is closed; one window,
whose every navigation goes through one arbiter. Setup counts only after a successful boot, so a
failed first boot offers "Re-run setup" instead of a boot loop.

## Consequences

- 🟢 **Good:** Every kernel and UI change reaches the desktop app without porting.
- 🟢 **Good:** Full SQL compatibility and real pooling; no database to install.
- 🔴 **Bad (accepted residual):** The installer carries a Postgres engine of roughly 130 MB and
  native modules per architecture, which rules out a universal macOS binary.
- 🔴 **Bad (accepted residual):** Two Node majors run the same kernel. On Electron's Node the
  kernel is checked only by the native-module load step and by starting a built app; no CI job
  runs its test suite there.
- 🔴 **Bad (accepted residual):** Secrets reach the kernel through the child environment,
  readable by same-user processes; free-port selection has a time-of-check-to-time-of-use window.
- ⚪ **Neutral:** Kernel code branches on the desktop flag in a few places (the first-user setup
  token, the update platform).

## Rules

The rules that implement this decision: [DEP-13](../areas/deployment.md#dep-13),
[DSK-1](../areas/desktop.md#dsk-1), [DSK-2](../areas/desktop.md#dsk-2).

## Changes

- 2026-12-11, #2980: servers, CI and development moved from Node 22 to Node 26; the decision is unchanged.
