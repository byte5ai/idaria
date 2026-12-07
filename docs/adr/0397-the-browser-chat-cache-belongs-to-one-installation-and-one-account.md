# 0397 — The browser chat cache belongs to one installation and one account

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner decision of 2026-12-07 (issue sweep 5, #2461): A+B, and the existing
  unkeyed cache is taken over only for chat ids the server already knows.
- **Supersedes:** — (refines [ADR-0146](0146-web-chat-is-a-kernel-route-with-ndjson-and-pinned-sessions.md)
  and [ADR-0180](0180-web-chats-belong-to-the-creating-account.md))

## Context and Problem Statement

The operator UI keeps every web chat in `localStorage` and pushes a chat that only the browser
has to the server on the next load, so a turn whose `PUT` failed is caught up. `localStorage`
belongs to the address (origin), not to the installation. A fresh installation served at an
address a browser used before (a reset with new volumes, a second customer instance on the same
port) therefore received that browser's chats from the old installation, owned by whoever signed
in first. ADR-0180 refuses writes to another account's existing chat, but a `PUT` for an unknown
id is a new chat. Which installation may a cached chat be written to, and what happens to the
cache that exists today?

## Decision Drivers

- Data must not cross installations without a deliberate act (ADR-0040: private stays private).
- The catch-up for a turn whose `PUT` failed must keep working without a click.
- The identity must survive a restore from backup and change with a fresh database; ENV and
  hostname do neither reliably.
- A stale tab that stays open across a reinstall must not write into the new installation.
- Older clients and API callers that write chats must keep working.

## Considered Options

- **A — Key the browser cache by an installation id the kernel owns** (plus the account).
- **A+B — A, and each cached chat remembers the installation that acknowledged it.**
- **C — The server always wins on load;** local-only chats are offered with "save" / "discard".
- **D — A kernel heuristic** refusing a first `PUT` that carries old history.
- **E — Clear the cache on sign-out, account change or first-admin setup.**

## Decision Outcome

Chosen option: **A+B**, with a kernel-side check of the installation on every cached write.

1. **Installation id.** The kernel holds one random id per database (`instance_identity`,
   migration 0139, read once per process by `platform/instanceIdentity.ts`). It is created
   with the database, never derived from ENV or the hostname: a restored backup keeps it, new
   volumes get a new one, a copy of the database shares it like it shares the chats. Without a
   database (in-memory backend) the id lives as long as the process, like the chats. The id
   names the installation and authorises nothing; it is not a secret.
2. **Contract.** `GET /api/chat/sessions` answers `{ sessions, instanceId, accountId }`
   (`accountId` is the caller's own `users.id`, as in `/auth/me`). `PUT /api/chat/sessions/:id`
   accepts the header `X-Idaria-Instance`; a value other than this installation's id answers
   `409 instance_mismatch` and stores nothing. A `PUT` without the header is unchanged (older
   UI builds, API callers). A successful `PUT` answers with `instanceId` and `accountId`; the
   UI reloads when either differs from the identity its cache belongs to. A failed id read
   fails closed (500 on the list and on every `PUT`).
3. **Cache key.** The UI stores chats under `idaria-chat-sessions:<instanceId>:<accountId>` and
   the active tab under `idaria-chat-active-id:<instanceId>:<accountId>`. It reads the cache
   only after the list named the installation and the account. Without that answer (server
   unreachable or failing, or a kernel from before this change) it shows and writes no cache:
   a remembered identity could be another installation's or another account's. Once an
   installation is confirmed, the caches of other installations in this browser are removed.
4. **Acknowledgement.** A cached chat records `ackedBy`, the installation that stored it (from
   the `PUT` answer, or because it was read from the server). On load, a chat only the browser
   has is pushed **only when it was never acknowledged** (its first `PUT` failed). A chat that
   was acknowledged and is no longer listed is read once more: a `404` means it was deleted,
   purged or lost with a restore, and it is dropped from the cache, not pushed back; otherwise
   (the list skipped an unreadable file, or the read failed) the local copy stays, unpushed.
   The reconcile's `PUT`s start only after its result is committed, so their acknowledgement
   is recorded. Chats both sides have keep the existing
   catch-up rules (#1071).
5. **The existing unkeyed cache** (`odoo-bot-chat-sessions`): on the first load after the
   upgrade, chats whose id the server lists for this account are taken over as acknowledged;
   the rest is dropped without a push, and the old keys (`odoo-bot-chat-sessions`,
   `odoo-bot-chat-active-id`, `odoo-bot-scope`) are removed. The cost is a chat whose
   very first `PUT` had failed before the upgrade, once per browser.
6. **No import.** Carrying chats to another installation is not offered. Chats that already
   crossed over are deleted in the UI by their owner; no operator tool.

### Consequences

- 🟢 **Good:** A browser never writes one installation's chats into another, also from a tab
  with this UI that stays open across a reinstall (the kernel refuses the write, not only the UI).
- 🟢 **Good:** Two accounts in one browser on one installation no longer see each other's
  cached chats (closes the residual named in ADR-0180's consequences).
- 🟢 **Good:** A chat deleted on another device or by a memory purge (ADR-0120/0186) is no
  longer resurrected by a browser that still has it cached.
- 🔴 **Bad:** Restoring an older backup drops, from each browser's cache, the chats created
  after that backup; they are not pushed back into the restored installation.
- 🔴 **Bad:** One-time loss of never-acknowledged chats in the old unkeyed cache on upgrade,
  and of never-acknowledged chats cached for another installation when the browser switches.
- 🔴 **Bad (residual):** A `PUT` without the header is still accepted, so a tab running a UI
  build from before this change, left open across a reinstall, can still write its cached chat.
  The window closes when that tab reloads. Refusing header-less creates is a later step once no
  older UI is in use. The chat turn route (`POST /api/chat/stream`) carries no history and is
  not checked.
- 🔴 **Bad (residual):** Caches of other accounts of the same installation stay in the browser
  until the error page's reset; signing out does not clear them (follow-up).
- 🔴 **Bad:** Without a list answer the chat page shows no cached chats (before, it showed the
  whole browser cache offline); a turn needs the server anyway.
- ⚪ **Neutral:** The id is read once per process. Restoring another installation's dump into a
  running kernel needs a restart, which a restore does anyway.
- ⚪ **Neutral:** The desktop app (ADR-0154) does not share an origin with a Docker install:
  its UI runs in Electron's own storage partition at `127.0.0.1:<free port>` chosen per start.
  The keyed cache also makes a port reuse between starts harmless.
- ⚪ **Neutral:** UI change in `byte5ai/idaria-admin`, delivered by a pin bump (ADR-0364).

## Pros and Cons of the Options

### A — Installation-keyed cache only

- 🟢 Fixes the root cause in the UI.
- 🔴 Within one key, a cached chat the server no longer has is still pushed back (resurrects
  deleted or purged chats); a stale tab is not stopped by the kernel.

### A+B — plus acknowledgement and a kernel check

- 🟢 Keeps the catch-up exactly where it is needed (a never-acknowledged chat) and nowhere else.
- 🔴 A new header and response fields; one more migration.

### C — Server wins, explicit save

- 🟢 Simple; moving data is a user act.
- 🔴 The failed-`PUT` catch-up needs a click; a UX change.

### D — Kernel heuristic on first writes

- 🟢 No UI change.
- 🔴 Heuristic; breaks a long chat whose first `PUT` failed; clock skew.

### E — Clear on sign-out / account change / setup

- 🟢 Trivial.
- 🔴 Misses the common case (no sign-out between installs); gives up the offline cache.

## More Information

- Issue #2461; kernel `middleware/src/routes/chatSessions.ts` (`CHAT_INSTANCE_HEADER`),
  `middleware/src/platform/instanceIdentity.ts`, migration `0139_instance_identity.sql`;
  UI `src/lib/core/chat-sessions.ts` and `src/lib/core/chat-cache-key.ts` in `byte5ai/idaria-admin`.
- Related: [ADR-0146](0146-web-chat-is-a-kernel-route-with-ndjson-and-pinned-sessions.md),
  [ADR-0180](0180-web-chats-belong-to-the-creating-account.md),
  [ADR-0184](0184-owner-less-legacy-chats-are-assigned-by-an-operator-tool.md),
  [ADR-0161](0161-web-ui-same-origin-front-and-runtime-proxy.md),
  [ADR-0154](0154-desktop-shell-supervises-the-unmodified-stack-with-bundled-postgres.md),
  [ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md).
