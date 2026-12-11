# 0135 — Channels are plugins behind one kernel contract; a channel type belongs to the plugin that claimed it first

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main); per-plugin core
  API view from #2092, extended in #2142
- **Replaces:** —

## Context

Teams, Telegram, Slack, Discord, WhatsApp, the public HTTP API and the canvas UI all bring messages
in and answers out. Each is an independently versioned plugin, most in their own repositories, yet
the kernel has to route their turns, mount their HTTP routes, take them down without a restart, and
trust what they report about who wrote what. Agents must stay channel-agnostic, and old channel
plugins must keep loading against a newer kernel and new ones against an older kernel.

What does a channel plugin get from the kernel, and what stops one channel plugin from acting for
another?

## Considered Options

- **A — One `ChannelPlugin.activate(ctx, core)` contract:** the kernel owns routing, mounts and
  ownership; capabilities are optional and feature-detected. Independent release cycles, at the
  cost of a wide contract surface that must stay additive.
- **B — Channel adapters compiled into the kernel,** one module per platform: no version skew, but
  lost because every platform SDK and its credential handling would land in the kernel, against
  [ADR-0014](0014-plugins-are-only-the-delivery-form.md).
- **C — Channels mount their own HTTP routes and call the agent runtime directly:** least kernel
  code, but lost because there is no clean deactivation, no ownership check, and platform shapes
  leak toward agents.

## Decision

Chosen option: **A**, because a new channel then is a plugin, and the kernel and the agents do not
change.

A channel plugin is activated with a core API and returns a handle that releases everything it
holds. Turns go in and answers come back in semantic, platform-neutral types; the plugin renders
them as Adaptive Cards, Block Kit or inline keyboards. Outgoing types change only additively within
a major, and every capability added after the first contract is optional and feature-detected on
both sides. The kernel mounts each channel route once and switches it off by a flag, so a channel
can be installed, upgraded and deactivated at runtime; a deactivated channel answers 503. The first
plugin to claim a channel type owns it until it deactivates, and each plugin gets a core API bound
to itself: what it emits and registers carries its id, and an event, provider or route for a
channel type or id another plugin holds is refused. Channel routes registered through this contract
now need a session like plugin routes ([ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md),
from ADR 0452), and the per-plugin binding was extended to turns
([ADR-0409](0409-a-turns-identity-is-the-kernels.md)).

## Consequences

- 🟢 **Good:** A new channel is a plugin; the kernel and the agents do not change.
- 🟢 **Good:** One plugin cannot redirect another channel's deliveries or state its authorship.
- 🔴 **Bad (accepted residual):** Ownership is first-come: if two installed plugins serve the same
  channel type, the one that activates first holds it until it deactivates.
- 🔴 **Bad (accepted residual):** Only the surfaces the per-plugin view lists are stamped with the
  plugin's id; the older provider registries keep their own ownership rules.
- ⚪ **Neutral:** A deactivated channel's routes stay mounted and answer 503 for the life of the
  process.

## Rules

The rules that implement this decision: [CHN-5](../areas/channels.md#chn-5),
[CHN-6](../areas/channels.md#chn-6), [PLG-48](../areas/plugin-platform-access.md#plg-48).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
