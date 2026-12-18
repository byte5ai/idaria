# 0384 — An agent may lead a team, without authority, and ask its members

- **Date:** 2026-12-04
- **Deciders:** Marcel Wege (owner), kernel maintainers
- **Replaces:** for lead → member, the grant rules of
  [ADR-0018](0018-consultation-instead-of-delegation.md) and the member's availability (ADR 0382)

## Context

Administrators want management with an accountant around it in the org chart. Agents are peers
([ADR-0012](0012-agents-are-virtual-employees.md)), and an asked agent used only what the asker
holds, so management had to hold the ERP itself. The owner: rights sit on the agent that needs
them; the assignment gives access. What does a team permit without becoming a data back door?

## Considered Options

- **A — A team edge with a closed list of effects; the edge permits asking.**
- **B — A lead column on the agent:** lost: no author or time; the runtime snapshot carries it.
- **C — Derive teams from grants:** lost: mixes "may ask" with "belongs to".
- **D — Give the area a head:** lost: contradicts ADR 0377.
- **E — A real hierarchy:** lost: contradicts ADR-0012 and ADR-0018.
- **F — The lead holds its team's systems:** lost: it could query them.
- **G — A grant field or switch per member:** lost: the owner wanted the assignment to suffice.
- **H — One lead per agent:** lost: an accountant may serve two departments.
- **I — Rendered answers read as closing line, model-repeated values or real values:** lost: no
  values, never held, or a breach of [ADR-0094](0094-privacy-shield-data-plane-boundary.md).
- **J — Re-ask instead of quoting team memory:** lost: a run per follow-up; no model can be made to ask.

## Decision

Chosen option: **A**: one act makes a team work; rights stay on the member.

An agent may have several leads; effects reach direct members only; no cycles. The edge draws the
org chart, brings members along when the lead's bot joins a room, and lets the lead ask a direct
member when a person who may use that lead started the turn (in a shared room, everyone on the
roster). Stored: [ADR-0491](0491-a-team-assignment-stores-the-consultation-settings-it-implies.md); removing the edge ends it. The member answers with its own grants; the
lead gains no tool, reads the answer as the member's model saw it, masked again, and decides in its
own voice. No reporting line, no delegation, no unattended team consultation. Team knowledge is
reused only while the lead still reaches the system. Open: that rule for any agent losing a system;
passing one member's data to another.

## Consequences

- 🟢 **Good:** one step makes a team; only members hold systems.
- 🔴 **Bad (accepted residual):** whoever may use a lead gets what a member delivers; a
  prompt-injected or careless lead can make it show data in the room (bound: the member's grants,
  the audience floor, the audit). Access adds up over all leads; nothing shows the union. "Lead" suggests authority.
- 🔴 **Bad (accepted residual):** one more model reads member figures (rendered answers: every safe
  cell up to the row cap); detectors can miss a name; outside a team, people in a redacted
  consultation see those cells. Framing member text as data lowers injection only. An
  answer repeating a value of the person's message is unreadable.
- 🔴 **Bad (accepted residual):** the identity judge can pass a wrong attribution or block a fair
  one; for memory it compares with what the lead kept.
- 🔴 **Bad (accepted residual):** rosters without e-mail (Discord, Telegram) give a lead for named
  people no team consultation; a grant's allowed capabilities do not narrow one; a member asked
  with the person's message lacks the lead's framing and sees all of it; instructions naming a team
  can mislead; unattended turns get no team list; a silent lead costs a model call.
- 🔴 **Bad (accepted residual):** labels are per turn or note: one team figure hides the whole item
  while the basis is gone or a lookup fails; what people saw stays seen; channel thread history is
  outside labels.

## Rules

The rules that implement this decision: [AGT-3](../areas/agent-model.md#agt-3), [AGT-60](../areas/agent-model-consultation.md#agt-60), [AGT-80](../areas/agent-model-teams.md#agt-80), [AGT-81](../areas/agent-model-teams.md#agt-81), [AGT-82](../areas/agent-model-teams.md#agt-82), [AGT-83](../areas/agent-model-teams.md#agt-83), [AGT-84](../areas/agent-model-teams.md#agt-84), [AGT-85](../areas/agent-model-teams.md#agt-85), [AGT-86](../areas/agent-model-teams.md#agt-86), [AGT-87](../areas/agent-model-teams.md#agt-87), [AGT-88](../areas/agent-model-teams.md#agt-88), [AGT-89](../areas/agent-model-teams.md#agt-89), [AGT-90](../areas/agent-model-teams.md#agt-90), [AGT-91](../areas/agent-model-teams.md#agt-91), [AGT-92](../areas/agent-model-teams.md#agt-92), [AGT-93](../areas/agent-model-teams.md#agt-93), [AGT-94](../areas/agent-model-teams.md#agt-94), [AGT-95](../areas/agent-model-teams.md#agt-95), [AGT-96](../areas/agent-model-teams.md#agt-96), [CON-34](../areas/conductor-actions.md#con-34), [PRV-36](../areas/privacy-runtime.md#prv-36), [WUI-15](../areas/web-ui-agents.md#wui-15).

## Changes

- 2026-12-18, #3288: a team stores settings (ADR-0491).
