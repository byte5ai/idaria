# 0300 — Entra directory people anchor channel identities and per-person tokens; they are not accounts

- **Date:** 2026-11-27
- **Deciders:** idaria maintainers (wave 7, issue #2335), on the owner's direction of 2026-11-27
  that not every Teams user gets an idaria web login
- **Replaces:** per-person tokens that existed only for web logins

## Context

Per-person tokens (a `per_user` MCP OAuth connection, later other credentials) need a stable
person. That person was a web login, reached from a channel only through an administrator link
([ADR-0225](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md)). Every
account is an administrator
([ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md)), so most Teams
colleagues never get one, yet some should connect their own Notion or GitHub. The tenant's Entra
directory knows who works there and who left, and the Teams plugin, not the kernel, holds the
Graph grant to read it. Who is that person, who keeps the list
current, and what happens when they leave?

## Considered Options

- **A — A kernel directory of people, fed by a channel-contributed Entra source (Graph delta).**
- **B — An account for every Entra user:** reuses everything keyed on accounts, but lost:
  every account is an administrator; it would hand the admin area to the whole tenant.
- **C — The kernel calls Graph with the Entra sign-in app:** works without Teams, but lost:
  that app would need admin-consented `User.Read.All` and the kernel a Graph client; the precedent
  keeps Graph in the Teams plugin.
- **D — No directory, a token per channel identity:** lost; nobody notices a leaver, a person holds
  one token per channel, and the link-holder risk of #2312 returns everywhere.

## Decision

Chosen option: **A**: credentials stay where they are, the kernel keeps identity and
lifecycle, nobody becomes an administrator by being known, and a leaver loses what was personal
without an administrator noticing.

A directory person is not an account: no password, session or role, and the account list stays
the list of web logins. The Teams plugin contributes the tenant's directory as a source (members,
no guests); the kernel stores the people and syncs on registration, every 6 hours and on
"Sync now". Only the plugin holding the `teams` channel type may register an Entra source, and the
first to register a tenant owns it: a source can deprovision a whole tenant. A person is
deprovisioned when Entra removes or disables them or a completed full read misses them, never
after a failed run or when a read misses over half of ten or more active people; their personal tokens are
revoked, their channel links undone, while memory entries, chats and datasets stay until an administrator
purges the user. Reactivation needs evidence, restores no tokens. Per-person tokens key on the
AAD object id, the same key an Entra web login uses, so a person later given a login keeps
their connections. A Teams sender who is an active person gets that key; other channels reach a
person only through an administrator link. Memory ownership is unchanged: a person is an attribute of
the user cluster holding their Teams identity, never a second owner. Every administrator act on the
admin "Directory" page is audited.

## Consequences

- 🟢 **Good:** A colleague without a web login can have personal connections, lost on leaving the
  tenant; no account is created, so the administrator boundary holds.
- 🟢 **Good:** One person key across Teams, linked channels and an Entra web login.
- 🔴 **Bad:** A new store, a sync loop and an admin page.
- 🔴 **Bad (accepted residual):** The directory needs Postgres; without it there is none.
- 🔴 **Bad (accepted residual):** Without an active Teams plugin holding `User.Read.All` no
  directory exists, and `per_user` servers stay web-only for channel users.
- 🔴 **Bad (accepted residual):** Deprovisioning lags Entra by up to one sync interval (6 hours)
  unless an administrator syncs; a Teams turn of a person disabled in between keys on them.
- 🔴 **Bad (accepted residual):** A Teams sender is a person by the plugin's attestation; the
  kernel narrows that to the plugin owning `teams`, nothing more.

## Rules

The rules that implement this decision: [AUT-30](../areas/auth-identity.md#aut-30),
[AUT-31](../areas/auth-identity.md#aut-31), [CHN-6](../areas/channels.md#chn-6),
[CHN-21](../areas/channels-adapters.md#chn-21), [MEM-39](../areas/memory-recall.md#mem-39),
[WUI-33](../areas/web-ui-admin.md#wui-33).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
