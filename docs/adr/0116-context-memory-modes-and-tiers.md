# 0116 — Context memory: one memory stack per chat context, four per-agent modes, fail-closed

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively; epic #860, design spec #870); owner
  decision of 2026-11-27 (issue #2290) on agents still on `off`.
- **Replaces:** one agent-wide memory stack built once per agent

## Context

An agent used to get one memory stack at build time: a note from one Teams team was quotable in
another on the next turn, and once web and API turns carried an account or key origin, every account
and key read what the others had asked it to remember. A turn's context comes from an independently
versioned channel plugin that must not widen a scope; an unknown context must never read as
"everything"; deliberate sharing must stay possible.

How is an agent's memory partitioned by chat context, and what happens when the context is unknown?

## Considered Options

- **A — A per-turn binder that builds the memory stack from the turn's origin,** a mode per agent,
  context tiers in a separate top-level tree.
- **B — One agent-wide tree with per-file owner metadata, filtered on read:** lost because the
  store has no per-file metadata, so every read path must filter itself.
- **C — One agent per context:** lost because administrators would maintain copies of one agent,
  with no shared agent tier.
- **D — Leave existing agents on `off`, at most with a warning:** the original no-flag-day rollout
  kept them unchanged; lost because it keeps cross-account reading on every older agent, against
  the owner decision that private knowledge stays private.
- **E — Remove `off` entirely:** lost because it allows no shared agent (such
  as a team-wide FAQ bot) and leaves old notes unreachable for good.

## Decision

Chosen option: **A**, with existing `off` agents moved to `members` and `off` kept only for an
explicitly shared agent, because a path-based binder is backend-agnostic, gives one place to reason
about the memory stack and never widens on bad input, and the switch deletes nothing.

Each agent has one of four modes: `off` (one shared tree for every turn), `enforce` (a context
writes its own tier and reads the agent tier read-only), `enforce-strict` (no agent tier) and
`members` (knowledge belongs to the people present when it was created). New agents start on
`members`; older standard agents on `off` were moved there, the switch recorded and shown to the
administrator. Choosing `off` requires confirming the agent is shared, and never applies to an agent with
capability grants. A missing or unresolvable context falls back to the shared core and the agent's
own tree, never more. A channel plugin can only name team, channel or user tiers. Transcripts stay
in one shared tree: `enforce-strict` and `members` context turns cannot read them, an `enforce`
context turn can. Known deviation: [#2867](https://github.com/byte5ai/idaria/issues/2867). Moving notes between tiers of one agent is an
audited administrator act. Related: [ADR-0019](0019-discretion-as-information-flow-control.md),
[ADR-0040](0040-one-graph-read-boundary-per-turn.md).

## Consequences

- 🟢 **Good:** A note from one room or account is not readable in another; the default for new
  agents is the strictest audience rule.
- 🟢 **Good:** Sharing is a recorded administrator act, reversible per agent.
- 🔴 **Bad (accepted residual):** Migrated agents no longer read notes written under `off`; they
  stay in the agent tier until an administrator returns the agent to `off` or promotes them.
- 🔴 **Bad (accepted residual):** `members` gives a group tier only when the channel reports a
  complete roster; groups on other channels lost shared memory after the switch. A channel that
  marks its roster complete must refresh it on membership events.
- 🔴 **Bad (accepted residual):** Only turns that carry an origin are context-bound; web chat, web
  routines and the public API carry one, other origin-less turns stay context-free.
- 🔴 **Bad (accepted residual):** API clients that set `off` must send `shared: true`.
- 🔴 **Bad (accepted residual):** Four modes multiply every read path's test matrix.
- 🔴 **Bad (accepted residual):** Keeping the context tiers apart from the agent's tree is a layout
  convention a refactor can break.

## Rules

The rules that implement this decision: [CHN-21](../areas/channels-adapters.md#chn-21),
[MEM-10](../areas/memory-context.md#mem-10), [MEM-11](../areas/memory-context.md#mem-11),
[WUI-26](../areas/web-ui-agents.md#wui-26).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
