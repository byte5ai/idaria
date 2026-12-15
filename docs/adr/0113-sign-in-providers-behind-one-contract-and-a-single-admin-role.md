# 0113 — Sign-in providers share one contract, every account is an administrator, passwords are strict outside development

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; the password policy by the owner, 2026-12-07 (#2463)
- **Replaces:** one hard-coded Entra sign-in with an e-mail whitelist; one 8–1024 character password rule

## Context

Administrators first signed in through hard-coded Entra. An open-source install has no tenant
and needs a local password; an enterprise wants Entra only, switchable without a restart. A local
password is the only factor of a full administrator, yet any 8 characters passed, even online. Which
mechanisms exist, who turns them on, what is an account, and which password rule applies?

## Considered Options

- **A — One provider contract, an instance whitelist plus a runtime-active subset, one role.**
- **B — Entra only** plus a break-glass token: no login without a tenant.
- **C — Providers as plugins now:** a broken one would lock the administrator out of its repair.
- **D — Roles now:** every route would need an authorisation decision at once; unenforced roles
  are no least privilege.
- **E — Strict only under `NODE_ENV=production`,** or **F — strict by default everywhere:** the
  compose file, also used for deployments, would silently run, or have to set, the weak rule.
- **G — A setting whose default follows `NODE_ENV`, plus a warning while relaxed.**
- **H — 12 characters:** below NIST SP 800-63B-4 for a single factor.
- **I — A strength estimator:** hard to explain, version-dependent, large dictionaries.
- **J — An online breach check:** an outbound call, impossible air-gapped; deferred.
- **K — Force changing weak existing passwords:** without self-service change it locks out a
  single-administrator install; ignoring them hides them.

## Decision

Chosen: **A** and **G** (15 characters, marking at sign-in), because a fresh install must log in
without an identity provider, a session must not enable what the instance owner ruled out, and
a deployed instance must refuse weak passwords without configuration.

Every mechanism (local password, Entra) implements one contract. The environment names the
allowed providers; an administrator toggles a subset, never more. An account is one provider
identity. Entra sign-ins pass an e-mail allow-list kept in the environment, not the vault,
so an undecryptable vault is no lock-out. Every account is a full administrator; guard rails are
structural (nobody disables their own account). An API key is never a session.

Passwords are relaxed (8–1024) or strict: at least 15, not common (bundled offline digest list) or
repeated, still 15 long without the account's context words; no composition rules or expiry. A
setting chooses; unset, only `NODE_ENV` exactly `development` is relaxed. Relaxed warns at boot
and in the UI (authenticated endpoint, never `/health`). Every setter runs one check. A sign-in
with a password the rule would refuse succeeds and marks the account, audited, until the password
changes.

## Consequences

- 🟢 **Good:** `docker compose up` gives a local login; a new provider is one registration; no
  password check leaves the instance.
- 🔴 **Bad (accepted residual):** No least privilege among administrators; the audit trail is the only
  control between them.
- 🔴 **Bad (accepted residual):** One person with a local and Entra account has two identities,
  audit actors and session versions.
- 🔴 **Bad (accepted residual):** Code assuming "session means administrator" must be found again for roles.
- 🔴 **Bad (accepted residual):** The relaxed warning is advice; production can run relaxed.
- 🔴 **Bad (accepted residual):** At 15 characters the breached list catches little; a keyboard
  walk plus a year passes.
- 🔴 **Bad (accepted residual):** The mark tells administrators and user-table readers a password is
  weak; only signed-in accounts get marked; nothing forces a change.
- 🔴 **Bad (accepted residual):** The source list's licence is unstated; shipping digests of a
  1,197-entry subset mitigates but grants nothing.
- 🔴 **Bad (accepted residual):** Passwords are hashed as sent: one set in decomposed Unicode
  fails when sent composed.
- 🔴 **Bad (accepted residual):** While setup is open, the public provider list's two lengths
  reveal the mode; no account exists yet.

## Rules

The rules that implement this decision: [AUT-24](../areas/auth-identity.md#aut-24),
[AUT-25](../areas/auth-identity.md#aut-25), [AUT-26](../areas/auth-identity.md#aut-26),
[AUT-27](../areas/auth-identity.md#aut-27), [AUT-28](../areas/auth-identity.md#aut-28),
[WUI-33](../areas/web-ui-admin.md#wui-33).

## Changes

- 2026-12-15, #2975: disabling a provider ends its sessions
  ([ADR-0483](0483-a-session-ends-when-its-sign-in-method-is-disabled.md)).
