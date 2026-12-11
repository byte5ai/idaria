# 0389 — Inviting an agent into a room lets the people in that room use it there

- **Date:** 2026-12-04
- **Deciders:** Marcel Wege (owner), kernel maintainers
- **Replaces:** availability as the only way into a shared room: an administrator had to name every
  person in the agent's availability ([ADR-0012](0012-agents-are-virtual-employees.md) item 4)

## Context

Availability decides who may use an agent. In a shared room a lead asks its team only when every
person on the roster may use the lead ([ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)).
On 2026-12-04 the owner invited an agent available to him alone into a group chat of four: it
refused the three others and never asked its team. The fix was an admin step that gave the three
the agent everywhere. The owner decided: the invitation is his decision about the people there.

Who may give an agent to a room by inviting it, to whom exactly, where does it hold, and when does
it end?

## Considered Options

- **A — Room access per person, from the roster at the invitation:** fails closed on an
  unreadable roster; needs a reconciliation on every membership event.
- **B — The room as a whole: whoever is in it may use the agent:** no roster needed, lost:
  whoever controls the membership (in a group chat every member, guests included) would
  control who reaches the agent and its team.
- **C — The invitation names the people in the agent's availability:** lost:
  the people get the agent everywhere and keep it, and a chat changes the administrator's configuration.
- **D — Leave it:** the admin step the owner decided against, giving more than the room needs.

Within A the owner also decided: later joiners are covered only when an entitled person adds
them; no room-size limit, against a proposed 25; a per-agent switch against invitation: later.

## Decision

Chosen option: **A**: the invitation is a decision about the people the inviter saw, in
that room, and nothing more.

Whoever adds an agent's own bot to a room gives it to the people on that room's complete roster at
that moment, only if they may use the agent by its own availability; an administrator role is
neither needed nor enough, and room access cannot be handed on. When the kernel installs the agent,
the triggering administrator is the giver, whatever person the channel names. Covered people may use the
agent, and through it its team, in that room only. Access lasts while the giver may use the agent,
and ends when the bot or the person leaves, or the administrator takes it back. Binding a chat
to an agent is the same act, with the administrator as giver. Discretion
([ADR-0019](0019-discretion-as-information-flow-control.md)), grants and availability are
unchanged. Administrators see every room an agent was given to and by whom; every change is audited.

## Consequences

- 🟢 **Good:** Inviting an agent is enough for the people there; access is bound to one room,
  named people and a giver.
- 🔴 **Bad (accepted residual, owner decision):** Every person who may use an agent may give it to
  a room of any size, a whole team with all its channels included, with everything the agent's team
  reaches, HR data too, without the broad-reach confirmation an administrator gets for the same reach.
  New is that the others ask their own questions; no per-agent switch against it yet.
- 🔴 **Bad (accepted residual):** Guests and people of another organisation on the roster are
  covered like anyone the inviter saw.
- 🔴 **Bad (accepted residual):** A person added later by somebody without the agent stops the lead
  from asking its team in that room until an entitled person repairs it; visible only in the
  administrator's list, not in the room.
- 🔴 **Bad (accepted residual):** Where a channel cannot read a complete roster, the invitation
  gives nobody anything, and the administrator names the people as before.
- 🔴 **Bad (accepted residual):** A change is seen up to 30 seconds later on another instance.

## Rules

The rules that implement this decision: [AGT-3](../areas/agent-model.md#agt-3),
[AGT-97](../areas/agent-model-rooms.md#agt-97), [AGT-98](../areas/agent-model-rooms.md#agt-98),
[AGT-107](../areas/agent-model-rooms.md#agt-107), [AGT-108](../areas/agent-model-rooms.md#agt-108),
[AGT-109](../areas/agent-model-rooms.md#agt-109), [AGT-110](../areas/agent-model-rooms.md#agt-110),
[AGT-111](../areas/agent-model-rooms.md#agt-111), [AGT-112](../areas/agent-model-rooms.md#agt-112),
[AGT-113](../areas/agent-model-rooms.md#agt-113), [CHN-23](../areas/channels-adapters.md#chn-23),
[WUI-11](../areas/web-ui-agents.md#wui-11), [WUI-15](../areas/web-ui-agents.md#wui-15).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
