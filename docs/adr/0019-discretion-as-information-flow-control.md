# 0019 — Discretion is information flow control: labels at entry, a flow rule at every egress

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; the team exception by the owner on 2026-12-08
- **Replaces:** context rules on memory recall only, off by default

## Context

Context rules covered only memory recall, off by default; capability results, outbound calls
and agent-to-agent messages had none: an HR one-to-one could reach a team channel, colleague agent
or CRM. Model output is not traceable per token, so the rule must be deterministic and hide
withholding. Later, a lead recalling other chats locked its writing member out of every
integration write (ADR 0431), and recalling a chat not everyone reads broke web search.

Whom may an agent tell what, and how much?

## Considered Options

- **A — Labels at entry, a turn label set, a flow rule at every egress, disclosure levels:**
  deterministic and complete; a broad kernel change.
- **B — Output filtering:** lost: paraphrases escape; late redaction reveals existence.
- **C — Memory rules only, on by default:** lost: other egresses stay uncovered.

For a writing team member (ADR 0431):

- **A1 — It starts without other chats' context labels and gets the lead's wording.**
- **A2 — It always gets the person's own message:** lost: the confirm turn is a bare "yes".
- **A3 — Keep it:** lost: writing through a recalling lead never works.
- **A4 — A wider declared readership:** lost: it must lie within the other chat's readers.

For a read whose input leaves:

- **R1 — Not checked.**
- **R2 — Checked like a write:** lost: search fails after recalls.

## Decision

Chosen: **A** (deterministic, one mechanism for every egress); **A1** (a team must work through
its lead); **R1** (research must not fail at random).

Everything an agent reads, except instructions and skills, carries labels. A turn carries the
union of what it read; every output and everything stored carries that set. Only a named
deterministic transformation (Shield masking, aggregates) lowers a label; a failing output is
refused whole or regenerated, never redacted afterwards. The flow rule runs at every egress:
answers, other agents, memory writes, outbound calls of writing or undeclared tools (undeclared
readership: nothing restricted, classified or from a chat not everyone reads). At disclosure level
`none` the answer is indistinguishable from "no such information". Memory rules are on, consultation grants disclose
nothing by default, and cross-context flows are audited by label, never content.

One exception, for this egress: in a team consultation
([ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)) whose member's manifest declares a write
tool, the member starts without other chats' context labels; source and classification labels
stay. The lead's full set is checked first, so the member learns nothing the room may not
know. What the member stores keeps the dropped labels. Ordinary consultations
([ADR-0018](0018-consultation-instead-of-delegation.md)) are not decided here.

## Consequences

- 🟢 **Good:** Sharing between agents and systems is safe to enable; writing through a lead works.
- 🔴 **Bad (accepted residual):** Transitive labels tighten long chats.
- 🔴 **Bad (accepted residual):** Administrators must declare integration readership to send restricted data.
- 🔴 **Bad (accepted residual):** Recalled knowledge in the lead's wording can be written into an
  integration with wider readers than its chat, which the flow rule used to refuse. Bounded by the
  room check, the kept labels and the human confirmation: word for word
  for CRM writes, otherwise only as strong as the integration made it under
  [ADR-0005](0005-two-phase-confirmation-for-writes.md), which the kernel does not enforce.
- 🔴 **Bad (accepted residual):** A read's input (a search query) can carry recalled
  context to its provider.
- 🔴 **Bad (accepted residual):** Administrator-written instructions and skills are unlabelled.
- 🔴 **Bad (accepted residual):** The audit names dropped labels, not what reached the integration.
- 🔴 **Bad (accepted residual):** A member whose plugin declares no tool effects, or writes only at
  runtime, is not narrowed: its writes through a recalling lead stay refused until the manifest
  declares `side_effects: write`.

## Rules

Implemented by: [AGT-73](../areas/agent-model-consultation.md#agt-73),
[AGT-74](../areas/agent-model-consultation.md#agt-74),
[AGT-75](../areas/agent-model-consultation.md#agt-75),
[AGT-76](../areas/agent-model-consultation.md#agt-76),
[AGT-77](../areas/agent-model-consultation.md#agt-77),
[AGT-78](../areas/agent-model-consultation.md#agt-78),
[AGT-79](../areas/agent-model-consultation.md#agt-79),
[AGT-145](../areas/agent-model-access.md#agt-145), [PRV-23](../areas/privacy-attachments.md#prv-23),
[PRV-34](../areas/privacy-runtime.md#prv-34).

## Changes

- 2026-12-14, #3032 (#2777): unlabelled instructions and skills accepted; nobody asked.
- 2026-12-17, #3285 (#3216): reads go unchecked; web search is a read.
