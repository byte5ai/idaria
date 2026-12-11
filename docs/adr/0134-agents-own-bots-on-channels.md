# 0134 — One bot per agent per channel; its key routes exclusively and its credentials stay in the channel plugin

- **Date:** 2026-11-25
- **Deciders:** Owner (byte5); Teams identities in #877 (epic #860), own bots on Telegram, Discord
  and Slack in #2145 (stream S7, spec 2042 §5.3)
- **Replaces:** —

## Context

[ADR-0012](0012-agents-are-virtual-employees.md) makes agents virtual employees and
[ADR-0013](0013-speaker-stamping-and-identity-guard.md) stamps every message with its speaker. On a
chat platform the visible sender is not a field of the message: in Teams the display name and icon
come from the app package, and a Telegram, Discord or Slack bot is one account. One shared bot that
answers "as" several agents cannot be shown truthfully. Spec 2042 asks for one identity per agent
where the platform allows it, and a message to an agent's bot must reach that agent and nobody
else, without a model in between.

How does an agent get an identity of its own on a channel, who holds the bot's credentials, and how
is a message to that bot routed?

## Considered Options

- **A — One bot per agent and channel type:** the channel plugin runs it, the kernel stores only the
  routing key and routes it exclusively. Truthful sender and deterministic routing, at the cost of
  provisioning per agent and channel.
- **B — One shared bot per channel; the agent is named in the message text:** no provisioning, but
  lost because the platform shows one sender for all agents; a speaker line in the text is the
  fallback where nothing better exists, not the target state.
- **C — The kernel stores bot credentials and hands them to channel plugins at start:** one place
  to rotate, but lost because the kernel would hold platform secrets it never uses, as a second copy
  next to the plugin's vault.

## Decision

Chosen option: **A**, because it makes the speaker true on the platform itself and keeps one
custodian per secret.

A channel plugin that can run several bots offers an agent-identity provider to the kernel. The
administrator enters a bot's credentials for an agent; the plugin says which bot they are, the kernel
checks the bot is free, the plugin starts it, and the kernel stores only which agent owns which bot
key on which channel. The credentials pass through the kernel once and stay in the plugin's vault;
the kernel never stores, echoes or audits them. One bot belongs to one agent, and an agent has at
most one bot per channel. Teams is a longer provisioning chain (app registration, bot, app package,
catalog, install) tracked separately, but routed the same way. A message to an agent's own bot goes
to that agent, ahead of any chat binding or default, and the answer leaves through the same
bot. There is no fallback identity: a send as an agent without a bot fails instead of going out
through another bot, and the bot of a deleted agent is refused, not answered by someone else.

## Consequences

- 🟢 **Good:** Name and avatar in the client are the agent's; the speaker is true on the platform,
  not only in the payload.
- 🟢 **Good:** Rate limits are per bot, so N agents have N budgets on Teams.
- 🔴 **Bad (accepted residual):** Every agent with an identity is one more app registration or bot
  account an administrator creates and maintains; Teams provisioning needs Graph application permissions
  and admin consent.
- 🔴 **Bad (accepted residual):** Two identity records (Teams and the other channels) with one
  routing view over both.
- 🔴 **Bad (accepted residual):** Platform limits remain: bots in Teams never see each other's
  messages, so agent-to-agent coordination stays server-side
  ([ADR-0018](0018-consultation-instead-of-delegation.md)).

## Rules

The rules that implement this decision: [CHN-3](../areas/channels.md#chn-3),
[CHN-4](../areas/channels.md#chn-4).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
