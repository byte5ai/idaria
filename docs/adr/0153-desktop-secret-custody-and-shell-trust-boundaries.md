# 0153 — The desktop shell holds the master keys, authenticates its own database and gates the renderer by origin and phase

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers
- **Replaces:** the first embedded database's `trust` authentication, where any local process
  could log in as superuser

## Context

A server install gets its two master keys (`VAULT_KEY`, `CREDENTIAL_KEYCHAIN_KEY`) from its
platform's secret store and its database from an administrator; the desktop app has neither. The
kernel refuses to boot in production mode without both keys, and replacing them loses the data
they encrypt. One window with one preload shows three kinds of documents: bundled pages (wizard,
loading screen), the loopback web UI, and whatever a sign-in redirect lands on, while the
recovery-key export returns `VAULT_KEY` itself. Other OS users and other local processes are
outside the trust boundary.

Who holds the keys on a desktop, who may reach the database, and which document may call the shell?

## Considered Options

- **A — Shell-held secrets, SCRAM, main-process IPC checks:** the shell generates and keeps all
  secrets in one OS-encrypted file, runs the database with SCRAM and a restricted kernel role,
  and decides every IPC call in the main process from the sender frame and the app phase.
- **B — The kernel's development fallback (keys written into the data directory):** no shell
  code; lost because it puts the master keys in the data volume, the weakness the server compose
  file warns about.
- **C — `trust` authentication on loopback and one bridge for every document:** simple, and how
  the first embedded database ran; lost because any local process is database superuser and any
  loaded page could ask for the vault key.

## Decision

Chosen option: **A**, because it keeps no plaintext-equivalent key next to the data, puts the
database behind a password no other process has, and makes the main process, not the page, the
boundary for every privileged call.

The shell keeps the master keys, the wizard's provider keys and both database passwords in one
file in the data folder, encrypted by the OS (Keychain, DPAPI, Secret Service). It fails closed: a
packaged build without OS encryption stores nothing, keys are created only when the file is
missing, and an unreadable file is never replaced. The database has two roles, both SCRAM only:
the superuser stays inside the shell, and the kernel uses a role that owns the database but cannot
create roles or bypass row security. The server listens on a private Unix socket (macOS, Linux) or
loopback TCP (Windows). Every IPC channel belongs to one surface and is checked in the main process
against the real sender frame and the current view; setup channels answer only the bundled wizard,
the web UI gets two harmless channels, foreign pages get none. Navigation stays on the app's own
loopback origins; other links open in the system browser. A wizard switch either changes the
kernel or does not exist.

## Consequences

- 🟢 **Good:** No plaintext-equivalent key next to the data, unlike the kernel's dev fallback.
- 🟢 **Good:** A local process without the password cannot log in; the kernel cannot run
  superuser statements.
- 🔴 **Bad (accepted residual):** The recovery key is `VAULT_KEY` itself and display-only, with
  no import path; a lost or unreadable secrets file without a snapshot means lost data.
- 🔴 **Bad (accepted residual):** `VAULT_KEY`, provider keys and the kernel role's password travel
  in the child environment, readable by same-user processes.
- 🔴 **Bad (accepted residual):** On Windows the loopback port is shared; another local user who
  binds it fails the boot (and learns no password).
- ⚪ **Neutral:** The pre-update snapshot copies the database and the secrets file, not the
  platform data folder (ADR 0152).

## Rules

The rules that implement this decision: [DSK-2](../areas/desktop.md#dsk-2),
[DSK-3](../areas/desktop.md#dsk-3), [DSK-4](../areas/desktop.md#dsk-4),
[DSK-5](../areas/desktop.md#dsk-5), [MEM-41](../areas/memory-stores.md#mem-41).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
