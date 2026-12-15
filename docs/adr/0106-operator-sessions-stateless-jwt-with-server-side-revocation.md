# 0106 — Administrator sessions: a stateless signed cookie, one evaluation function, revocation by a per-user version

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively); renewal with an
  absolute cap in #965 (PR #1190), server-side revocation in PR #1262
- **Replaces:** a stateless signed cookie with no server-side revocation and uncapped renewal

## Context

An administrator signs in to idaria Admin through a login provider, and from then on every `/api`
request, every channel WebSocket and every plugin admin router has to decide whether that sign-in
still stands. idaria started with a stateless signed cookie, which no server can end early, and
which a renewal chain could keep alive forever. The drivers: no session table, since a kernel
without Postgres must still verify a cookie; "signed out" holds on every replica from the next
request on; a stolen cookie cannot live forever through renewals; every consumer reaches the same
verdict; a database blip does not sign every administrator out. How does a stateless session stay
bounded, revocable and identical for every consumer?

## Considered Options

- **A — Stateless signed JWT cookie, a per-user session version checked on every evaluation,
  explicit renewal with an absolute cap.** Revocation is one indexed read on a row the kernel has
  anyway; coarser than a session table, because all devices of a user end together.
- **B — Server-side session table (opaque id, one row per sign-in):** per-device revocation and
  listing for free, but lost as a second store to migrate, prune and keep consistent, with no
  answer without Postgres.
- **C — Stateless JWT only, short lifetime, no revocation:** no database read per request, but lost
  because a copied cookie outlives a sign-out and a password reset.
- **D — JWT plus a "revoked before" timestamp or a per-session denylist:** a denylist gives
  per-device sign-out but needs pruning; a timestamp has second granularity, so it either refuses a
  sign-in made in the same second or accepts a token minted just before it.

## Decision

Chosen option: **A**, because it bounds and revokes a session without a second store.

The session is a signed cookie (`HttpOnly`, `SameSite=Lax`) valid for a 4-hour window. Exactly one
evaluation decides whether a session stands, and every consumer uses it: the API gate, plugin
routes and `ctx.operatorAuth`, the channel WebSocket and its open-socket re-checks, and renewal.
Each user has a session version, carried in the token; the session stands only while the user row
exists, is active, is the same row, and still has that version, with no cache. Sign-out, an administrator
password reset and disabling the account bump the version together with the change, and deleting
the user ends its sessions. Renewal happens only on an explicit request, re-checks the principal
and fails closed, and can never extend past an absolute cap from the original sign-in (12 hours by
default, configurable). Rotating the signing key signs everyone out. Open connections close at
their token's expiry and re-check the session while they run. A revocation lookup that cannot run
answers "unavailable", not "signed out", and the UI returns to the login page only when the
session is really gone. CSRF protection rests on `SameSite=Lax` with no token layer, for kernel and
plugin routes alike, and no CORS middleware is mounted.

## Consequences

- 🟢 **Good:** A sign-out, reset or disable holds on every replica from the next request on.
- 🟢 **Good:** One function decides; a new consumer cannot invent its own notion of "valid".
- 🟢 **Good:** Upgrading signs nobody out: tokens without a version read as version 0.
- 🔴 **Bad (accepted residual):** Sign-out is per user, not per device. A per-device sign-out would
  need a denylist keyed by session id.
- 🔴 **Bad (accepted residual):** Every authenticated request costs one database point read.
- 🔴 **Bad (accepted residual):** Without Postgres there is no user table; the revocation guard
  stays unattached and every signature-valid session passes (the boot log says so).
- ⚪ **Neutral:** Renewal runs only on an explicit click; silent activity-based renewal is
  deliberately not implemented.

## Rules

The rules that implement this decision: [AUT-5](../areas/auth.md#aut-5),
[AUT-6](../areas/auth.md#aut-6), [AUT-7](../areas/auth.md#aut-7),
[WUI-33](../areas/web-ui-admin.md#wui-33).

## Changes

- 2026-12-15, #2975: a session also ends with its sign-in method
  ([ADR-0483](0483-a-session-ends-when-its-sign-in-method-is-disabled.md)).
