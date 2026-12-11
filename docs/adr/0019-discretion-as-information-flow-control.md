# 0019 — Discretion is information flow control: labels at entry, a flow rule at every egress

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; the team exception by the owner on 2026-12-08
- **Replaces:** context rules on memory recall only, off by default

## Context

Context rules covered only memory recall, off by default. Capability results, outbound
calls and agent-to-agent communication had none: what an agent learned in an HR one-to-one could
reach a team channel, a colleague agent or a CRM. Model output cannot be traced token by token, so
the rule must be deterministic and not reveal that something was withheld. Later, a
team lead that recalls other chats locked its writing member out of every integration
write (ADR 0431).

How does an agent always know whom it may tell what, and how much?

## Considered Options

- **A — Labels at entry, a turn label set, a flow rule at every egress, disclosure levels:**
  deterministic and complete; a broad kernel change.
- **B — Output filtering:** lost because paraphrases escape filters and redacting afterwards
  reveals that something existed.
- **C — Memory rules only, on by default:** lost because capabilities, agent-to-agent and outbound
  calls stay uncovered.

For a team member that can write (ADR 0431):

- **A1 — It starts without other chats' context labels and gets the lead's wording.**
- **A2 — It always gets the person's message:** lost because the confirm turn arrives as a bare
  "yes" and the lead's work (which partner, which opportunity) is lost.
- **A3 — Keep it:** lost because writing through a lead that recalled never works.
- **A4 — A wider declared readership:** lost because the integration's readers must lie within the
  other chat's; wider makes it worse.

## Decision

Chosen option: **A**, because it is deterministic and covers every egress with one mechanism; **A1**
for writing team members, because a team must work through its lead.

Everything an agent reads carries labels. A turn carries the union of what it read, every output
carries that whole set, and labels persist into everything stored. A label is lowered
only by a named deterministic transformation (Privacy Shield masking, a deterministic aggregate); an
output that fails the rule is refused whole or regenerated, never redacted afterwards. The flow rule
runs at every egress: answers, other agents, memory writes, outbound calls (an integration without
declared readership gets no restricted or classified data). At disclosure level `none` the answer
is indistinguishable from "no such information". Memory rules are on and consultation grants
disclose nothing by default; every cross-context flow is audited with labels, never content.

One stated exception, for this egress and no precedent: in a team consultation
([ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)) whose member declares a write tool in its
manifest, the member starts without other chats' context labels; source and
classification labels stay. The check on the lead's full set runs first, so nothing reaches the
member the room may not know. What the member stores keeps the dropped labels. Ordinary
consultations ([ADR-0018](0018-consultation-instead-of-delegation.md)) are not decided here.

## Consequences

- 🟢 **Good:** Sharing between agents and systems is safe enough to enable; writing through a lead works.
- 🔴 **Bad (accepted residual):** Transitive labels make long chats progressively stricter.
- 🔴 **Bad (accepted residual):** Administrators must declare integration readership to send restricted
  data out.
- 🔴 **Bad (accepted residual):** Recalled knowledge in the lead's wording can be written into an
  integration with wider readers than its chat, which the flow rule used to refuse. Bounded
  by the room check, the kept source and classification labels, and human confirmation:
  verbatim for CRM writes, otherwise as strong as the integration made it under
  [ADR-0005](0005-two-phase-confirmation-for-writes.md), which the kernel does not enforce.
- 🔴 **Bad (accepted residual):** The audit names the dropped labels, not what reached the integration.
- 🔴 **Bad (accepted residual):** A member whose plugin declares no tool effects, or writes only at
  runtime, is not narrowed: its writes through a lead that recalled stay refused until the manifest
  declares `side_effects: write`.

## Rules

The rules that implement this decision: [AGT-73](../areas/agent-model-consultation.md#agt-73),
[AGT-74](../areas/agent-model-consultation.md#agt-74),
[AGT-75](../areas/agent-model-consultation.md#agt-75),
[AGT-76](../areas/agent-model-consultation.md#agt-76),
[AGT-77](../areas/agent-model-consultation.md#agt-77),
[AGT-78](../areas/agent-model-consultation.md#agt-78),
[AGT-79](../areas/agent-model-consultation.md#agt-79),
[AGT-145](../areas/agent-model-access.md#agt-145), [PRV-34](../areas/privacy-runtime.md#prv-34).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
