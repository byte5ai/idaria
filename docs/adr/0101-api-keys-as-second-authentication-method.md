# 0101 — API keys are a second authentication method: one shared implementation, a service identity per key, exact scopes

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main); issues #438 and
  #439 (PR #549), lifecycle, scope catalog and administration audit #1327–#1329 (PR #1425)
- **Replaces:** bearer keys implemented inside the `@idaria/channel-api` plugin only

## Context

A server-to-server caller (the driving case was a Laravel/PHP integration) has no human behind it
and no cookie to present. The first bearer keys lived inside the `@idaria/channel-api` plugin; then
the kernel needed the same check for the public MCP endpoint, and the kernel must never import a
channel plugin. The drivers: exactly one implementation of a security primitive, a key never
mistaken for a signed-in administrator, no upgrade that widens an existing key, no usable keys
from a leaked database or vault, and no new infrastructure for v1. What is an API key in idaria:
whose identity does it carry, what may it do, how is it stored, and where does the code live?

## Considered Options

- **A — A shared workspace package; each key is its own service identity with an exact scope set;
  hash-only storage in the vault.** Routes must opt in explicitly, and a scope vocabulary has to be
  maintained.
- **B — Keys act on behalf of a user (delegation or impersonation):** per-user permissions would
  apply to API calls, but it is a trust boundary to design and police, and nothing needed it.
- **C — A key synthesises an administrator session, so existing routes just work:** lost because every
  session carries the administrator role, so every session-reading route would treat a key as an
  administrator.
- **D — Keep the implementation in the channel plugin and copy it into the kernel:** lost because a
  second implementation of a credential check is how it quietly diverges.

## Decision

Chosen option: **A**, because it gives one implementation, an auditable identity and least
privilege per key.

One package, `@idaria/api-key-auth`, serves the kernel and plugins alike. A key is its own service
identity; nothing lets it act on behalf of a user, and it never produces an administrator session: a
route accepts machine callers only by opting in. Scopes are `<resource>:<action>` strings or the
global `*`, matched exactly with no prefix wildcards; creation accepts only known scopes. An
upgrade never widens a key: an old record without scopes keeps the one capability it had when
minted, never `*`, and a malformed scope field authorises nothing. The plaintext is shown once;
only a hash of a 256-bit random value is stored. Keys expire, revoke at once, and can be deleted
only once inactive, so a delete is never an unaudited revoke. Every call past verification is
logged with its real outcome, and key administration stays behind the administrator session and is
audited with the administrator as actor.

## Consequences

- 🟢 **Good:** Every action traces to exactly one key; there is no impersonation boundary to police.
- 🟢 **Good:** A vault leak yields hashes of 256-bit random values, not keys.
- 🟢 **Good:** New scoped surfaces do not silently extend old keys.
- 🔴 **Bad (accepted residual):** The rate limit is in memory per process: with N replicas the
  effective ceiling is N times the configured value, and a restart clears it. Accepted for v1.
- 🔴 **Bad (accepted residual):** A key cannot carry an end user's identity; per-user data rules
  cannot apply to an API caller beyond what the key's binding allows.
- 🔴 **Bad (accepted residual):** Verification walks every stored key; cost grows linearly with the
  key count.
- ⚪ **Neutral:** There is no rotation primitive; rotation is create plus revoke.

## Rules

The rules that implement this decision: [AUT-1](../areas/auth.md#aut-1),
[AUT-2](../areas/auth.md#aut-2), [AUT-3](../areas/auth.md#aut-3), [AUT-4](../areas/auth.md#aut-4).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
