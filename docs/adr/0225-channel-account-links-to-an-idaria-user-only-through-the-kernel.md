# 0225 — A channel account is linked to an idaria user only by the kernel, on an administrator-issued pairing

- **Date:** 2026-11-26
- **Deciders:** idaria maintainers, following the wave 5 recheck of issue #1995
- **Replaces:** plugin-side pairings that confirmed "connected as <name>" but bound the chat to no one

## Context

The Telegram channel's pairing confirmed "connected as <name>", yet the administrator typed a free-text
identity, the plugin kept it in its own store, and every turn still ran as the raw Telegram id
(#1995). Other channels had the same gap: an identity without a verified e-mail or an AAD object id
(Telegram, WhatsApp, iMessage) always got its own user cluster, which nothing could join to the
person who signs in to the web UI. A link widens what a channel account reaches (memory, datasets,
`per_user` MCP tokens), and identity belongs to the kernel, not to plugins. Should a pairing link a
channel account to an idaria user, or only allow it to chat; and if it links, who owns the link?

## Considered Options

- **A — The kernel owns the link:** the administrator picks the user from the kernel's list, the plugin
  attests only the channel identity it received, the kernel validates, records and applies it.
- **B — The plugin owns the link** and names the idaria user on every turn: lost, because any
  plugin could make its turns run as any user, which breaks the kernel's ownership of identity and
  the agent envelope.
- **C — No link, the pairing is a DM allow-list,** worded "allowed to chat": lost, because the
  person and the administrator never get what pairing promises, and every channel keeps a second,
  unlinked identity per person.

## Decision

Chosen option: **A**, because identity stays in one place, plugins never read the kernel's user
table, and widening what a channel account reaches becomes a recorded administrator decision.

A link is one kernel fact: this channel account belongs to this idaria user (or, for Entra
directory people, to that person), with who linked it and when, audited. The administrator issues it:
the pairing deep link carries a single-use, short-lived offer the kernel created for a user the
administrator picked, never free text; the plugin redeems it with the channel identity the platform
gave it, and only for its own channel type. The kernel then derives the turn's user, principal and
MCP key from the linked user's cluster; no plugin field names the user. Unlinking is a kernel
operation too: the identity gets its own cluster again, and nothing written while linked moves. A
channel plugin keeps only its pairing token and DM allow-list, and until a kernel link exists it
says "allowed to chat", never "connected as".

## Consequences

- 🟢 **Good:** "Connected as Anna" is true; her datasets and `per_user` MCP tokens are hers in
  Telegram too.
- 🟢 **Good:** One mechanism for every channel without a verified e-mail, and every link is an
  audited administrator act.
- 🔴 **Bad:** The largest of the three options: it needed a graph operation that re-points an
  identity to another cluster, a kernel link service with a user picker for plugins, and a change
  to how the turn identity is derived.
- 🔴 **Bad (accepted residual):** Memory tiers stay keyed per channel; a linked account does not
  see the web user's memory until cross-channel memory is decided, which this record does not do.

## Rules

The rules that implement this decision: [AUT-29](../areas/auth-identity.md#aut-29),
[AUT-45](../areas/auth-ownership.md#aut-45), [CHN-21](../areas/channels-adapters.md#chn-21).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
