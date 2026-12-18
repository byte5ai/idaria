# 0018 — Consultation instead of delegation between agents

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; revised by the owner (ADR 0379, ADR 0382)
- **Replaces:** hidden delegation to helpers and the delegated answer (#332)

## Context

Agents delegated to hidden helpers without identity, with the parent's scope. No
setting named a target, so nothing permitted A to ask B, and a consulted agent could
hand A data A may not see. Asking a
colleague must add skill and judgement, never access, and what B contributes must reach people as
B's.

How may agents work together as colleagues without widening anyone's access?

## Considered Options

- **A — Directed consultation grants; access is the intersection; B answers through its own
  identity, to askers B is available to.**
- **B — Free delegation with B's full access:** lost because any agent reaches any data through a
  colleague.
- **C — No agent-to-agent communication:** lost: no team effect, the reason for virtual employees.
- **D — A's message carries B's contribution as an attributed block where B has no identity of
  its own:** lost (ADR 0379) because to the
  reader that is A speaking for B.
- **E — B's answer through the shared bot with a name line:** lost because the sender the chat
  shows is not the speaker ([ADR 0013](0013-speaker-stamping-and-identity-guard.md)).
- **F — The grant alone decides; availability only shapes the refusal text, or filters only the
  tool list:** lost (ADR 0382) because the tool list and refusals told people about colleagues
  they may not address, and naming a slug bypasses a list filter.

## Decision

Chosen option: **A**, because it is safe by construction, visible and auditable.

Consultation is the only way an agent reaches another agent's envelope: A calls `consult`, one
level deep, within budgets and a timeout. Outside a team it needs `may_consult` on A, `consultable`
on B (both off by default) and an administrator-managed, audited, directed grant A→B; Conductor
discussions and relays need the same grants. B runs with its own identity, instructions and model;
its data access is the intersection of the grant, B's grants, A's grants and the audience's rights,
and it writes nothing to its memory. Without an active audience floor the consultation is refused.
B must be connected to the chat with an identity of its own (the web chat, or its own bot
in a messenger group), or is not consulted. B's answer goes out as B's own message,
unaltered; A sees a masked view and may only refer to it. Availability
decides first: with a person asking, `consult` offers and reaches only colleagues available to that
person, and refusals reveal nothing about colleagues they may not address. Inside a team the
assignment itself lets a lead ask its direct members, who answer with their own rights
([ADR 0384](0384-an-agent-may-lead-a-team-of-agents.md)); its lead carries a member
without its own identity ([ADR 0490](0490-a-lead-carries-the-answer-of-a-team-member-without-an-identity-of-its-own.md)). Discretion is
[ADR 0019](0019-discretion-as-information-flow-control.md).

## Consequences

- 🟢 **Good:** No agent becomes a data back door; the chat shows who speaks.
- 🔴 **Bad (accepted residual):** Intersection makes some consultations less useful; intended.
- 🔴 **Bad (accepted residual):** Consultation depends on discretion labels and the audience
  provider.
- 🔴 **Bad (accepted residual):** Outside a team: no consultation in a one-to-one messenger chat or
  through the shared bot, which is never an identity of its own.
- 🔴 **Bad (accepted residual):** B's message can appear although A's answer is withheld
  afterwards.
- 🔴 **Bad (accepted residual):** In Slack B answers in the channel, not the thread; in a Teams
  channel thread B's bot needs a reference to that thread.
- 🔴 **Bad (accepted residual):** Judging the rest of an answer after a mention or a `consult` makes
  streaming less fluent and costs at least one more judge call.
- 🔴 **Bad (accepted residual):** A grant does nothing for people B is not available to, and the
  tool list, with the prompt cache, differs per asker.

## Rules

The rules that implement this decision: [AGT-56](../areas/agent-model-consultation.md#agt-56), [AGT-57](../areas/agent-model-consultation.md#agt-57), [AGT-58](../areas/agent-model-consultation.md#agt-58), [AGT-59](../areas/agent-model-consultation.md#agt-59), [AGT-60](../areas/agent-model-consultation.md#agt-60), [AGT-61](../areas/agent-model-consultation.md#agt-61), [AGT-62](../areas/agent-model-consultation.md#agt-62), [AGT-63](../areas/agent-model-consultation.md#agt-63), [AGT-64](../areas/agent-model-consultation.md#agt-64), [AGT-65](../areas/agent-model-consultation.md#agt-65), [AGT-66](../areas/agent-model-consultation.md#agt-66), [AGT-67](../areas/agent-model-consultation.md#agt-67), [AGT-68](../areas/agent-model-consultation.md#agt-68), [AGT-188](../areas/agent-model-teams.md#agt-188), [CON-34](../areas/conductor-actions.md#con-34), [WUI-24](../areas/web-ui-chat.md#wui-24).

## Changes

- 2026-12-18, #3288: a lead carries a team member without its own identity (ADR 0490).
