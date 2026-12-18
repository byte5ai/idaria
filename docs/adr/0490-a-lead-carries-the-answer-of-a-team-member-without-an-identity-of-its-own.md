# 0490 — A lead carries the answer of a team member without an identity of its own

- **Date:** 2026-12-18
- **Deciders:** kernel maintainers (proposed in #3288)
- **Replaces:** for a lead asking its direct member, the rule of
  [ADR-0018](0018-consultation-instead-of-delegation.md) that an agent without an identity of its own in
  the chat is not consulted

## Context

A consulted agent answers under its own identity or is not consulted (ADR-0018). In a messenger that
means a bot of its own for every agent, present in the chat. Instances usually run one bot per
channel, so a team ([ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)) never worked there: the
administrator saw it as ready, the person asked the lead and was told the member is not connected.
The permission followed from the assignment, the delivery did not.

How does a person get a team member's answer in a chat where that member cannot speak for itself?

## Considered Options

- **A — The lead passes on what its model could read of the member's answer, in its own voice, naming
  the member; nothing is posted for the member.**
- **B — Keep refusing (the rule until now):** lost: a team is unusable on an instance with one bot per
  channel, and the person cannot fix it.
- **C — The lead's message carries the member's words as an attributed block:** lost in ADR-0018
  (option D): to the reader that is the lead speaking for the member.
- **D — The member's answer through the shared bot with a name line:** lost in ADR-0018 (option E):
  the sender the chat shows is not the speaker
  ([ADR-0013](0013-speaker-stamping-and-identity-guard.md)).
- **E — Provision a bot per member automatically:** lost: a channel application and its invitation
  into a room are an administrator's acts outside the kernel.
- **F — Carry for any granted colleague, not only a team member:** lost: outside a team the asker's
  model reads nothing of the answer, so there is nothing it could pass on.

## Decision

Chosen option: **A**, because it uses only what a lead may already do with a member's answer.

Inside a team, a member that cannot post in the chat as itself (no bot of its own on the channel, its
bot not in the room, a channel without named identities, a one-to-one chat) is asked all the same. It
runs as in every team consultation and is told that its lead reads the answer and passes it on. No
message goes out in its name. The lead gets the masked view it always gets and is told that the person has not
seen it: it gives the facts the person asked for in its own words, says whose they are, says where it
cannot show a value, and does not stay silent. The identity judge allows exactly that and still blocks
anything attributed to the member that its answer does not contain. A member with its own bot in the
chat answers as itself, as before. Outside a team, and in a turn without a chat, nothing changes.

## Consequences

- 🟢 **Good:** A team works on every channel once it is assigned; no value reaches a model that could
  not see it before, and no words go out under a sender who did not write them.
- 🔴 **Bad (accepted residual):** The person reads the lead's wording of the member's answer, not the
  member's own; a model can shorten or misstate it, and the judge can miss a wrong figure.
- 🔴 **Bad (accepted residual):** Values the member's Privacy Shield keeps from models do not reach the
  person there; with the member's own bot, or in the web chat, they would. The lead says so.
- 🔴 **Bad (accepted residual):** An answer the lead's model may not read (a member without a Privacy
  Shield, wording that may hold a surrogate) reaches nobody and is shown as the member not answering.
- 🔴 **Bad (accepted residual):** The chat no longer shows that a second agent worked; only the lead's
  sentence and the audit say so.

## Rules

The rules that implement this decision: [AGT-188](../areas/agent-model-teams.md#agt-188), [AGT-61](../areas/agent-model-consultation.md#agt-61), [AGT-81](../areas/agent-model-teams.md#agt-81), [AGT-88](../areas/agent-model-teams.md#agt-88), [AGT-96](../areas/agent-model-teams.md#agt-96).

## Changes
