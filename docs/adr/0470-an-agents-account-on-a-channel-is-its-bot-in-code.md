# 0470 — An agent's account on a channel is its bot in code; a person's channel account keeps its name

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "channel identity" / "own identity" for the agent side of
  [ADR-0134](0134-agents-own-bots-on-channels.md)

## Context

The code said "channel identity" for two things: the account an agent has on a channel (the
product word is bot) and the account of a person on a channel, which the knowledge graph stores
as a node and links to an idaria user
([ADR-0225](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md)). The owner
decided on 2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
Which of the two becomes `bot`?

## Considered Options

- **A — Only the agent side becomes `bot`; the person side keeps "channel identity".**
- **B — Rename both:** lost because a person is not a bot.
- **C — Rename the person side to another word in the same change:** lost because the graph type
  is stored in every instance and declared by plugins; it is a rename of its own.

## Decision

Chosen option: **A**.

The agent side is `bot`: the table of an agent's bots, the administrator routes
(`…/agents/:slug/bots`, answer field `bot`), the manifest words of a blueprint (`own_bot`,
`own_bot_send`, the setting `own_bot_channels`), the plugin API (sending "as own bot", the
channel types an agent has a bot on), the error codes and the audit actions.

A manifest that still says `own_channel_identity` or `own_identity_send` is refused by name at
upload, install and start. One core migration renames the table with its constraints and its
notify trigger; rows are unchanged.

Frozen or kept, pinned by a test:

- **The person side:** the graph type `ChannelIdentity`, the link between a channel account and
  an idaria user, the identity form `channel_identity` and the audit actions
  `channel_identity.link` / `unlink`. Stored nodes and plugin declarations carry them.
- **Other identities** keep their names because they are not a bot's record: the provider that
  resolves how an agent appears, an agent's Microsoft Teams identity, and the outcome
  `no_identity` of a send.
- **Audit rows** written before keep `agent.channel_identity.set`.

## Consequences

- 🟢 **Good:** "Bot" always means an agent's account on a channel; "channel identity" always a
  person's.
- 🔴 **Bad:** Breaking for idaria Admin and for the moderator plugin, whose manifest names the
  bot words.
- 🔴 **Bad (accepted residual):** No rollback across the migration. An older kernel reads the
  missing table as "no bots": bots other than Teams stop routing, silently.
- 🔴 **Bad (accepted residual):** Two families of names stay close together (bot, channel
  identity, Teams identity); the area spec says which is which.

## Rules

The rules that implement this decision: [CHN-27](../areas/channels.md#chn-27),
[PLG-132](../areas/plugin-platform.md#plg-132), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
