# 0483 — A session ends when its sign-in method is disabled

- **Date:** 2026-12-15
- **Deciders:** idaria maintainers (issue #2975)
- **Replaces:** sessions that outlived their disabled sign-in method until they expired

## Context

An administrator can switch a sign-in method off at runtime, for example because the identity
provider behind it is compromised. That stopped new sign-ins and renewals with the method, but a
session already signed in with it kept working until it expired, up to four hours later, on every
admin route, including the one that switches the method back on. The settings page said the change
takes effect without a restart, so an operator assumed those users were out. What happens to the
running sessions of a sign-in method once it is no longer active?

## Considered Options

- **A — The session evaluation refuses a session whose sign-in method is not active,** read from
  the set of active methods each kernel process already keeps.
- **B — Keep the sessions and say so in the documentation and the UI:** lost, because an operator
  locking out a compromised method would have to disable or sign out every account by hand, and a
  session of the disabled method could enable it again.
- **C — Bump the session version of every account of the method when it is disabled:** exact on
  every replica, but lost because it covers only the toggle, not a method that is inactive after a
  restart or lost its configuration, and enabling the method again would not bring the sessions
  back.
- **D — Read the stored set of active methods on every request:** exact on every replica, but lost
  as a second database read per request for a set that changes a few times a year.

## Decision

Chosen option: **A**, because it closes the gap for every way a method becomes inactive without
another read per request.

A session stands only while the sign-in method it was signed in with is active. The one session
evaluation every consumer shares decides this, so API requests, plugin routes, channel sockets,
event streams and renewal agree. A session of an inactive method is refused like a revoked one,
and the UI returns to the login page. This covers a method an administrator disabled, one a stored
setting leaves inactive after a restart, and one that is no longer configured. The session is not
destroyed: when the method is enabled again, a session that has not expired works again. An
administrator still cannot disable the method of their own session or the last active method, so
the change cannot lock out the person making it.

## Consequences

- 🟢 **Good:** Disabling a method locks its users out at once, as the settings page says.
- 🟢 **Good:** A session of a disabled method can no longer enable it again.
- 🔴 **Bad (accepted residual):** Each kernel process keeps its own set of active methods. With
  several replicas, only the one that took the toggle refuses the sessions at once; the others
  follow at their next start, as they already do for new sign-ins.
- 🔴 **Bad (accepted residual):** Open sockets and event streams of the method are not closed by a
  push; they end at their next session re-check: a channel socket at its next frame once the
  re-check interval has passed (5 seconds by default) or within about a minute while idle, an
  event stream at its next heartbeat (25 seconds).
- ⚪ **Neutral:** Enabling the method again revives its unexpired sessions. To end them for good,
  disable the accounts, or rotate the session signing key and restart every kernel process.

## Rules

The rules that implement this decision: [AUT-115](../areas/auth-sessions.md#aut-115),
[AUT-6](../areas/auth.md#aut-6), [AUT-24](../areas/auth-identity.md#aut-24).

## Changes
