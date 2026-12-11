# 0036 — Agent names are not personal data; a human's name vetoes the exemption

- **Date:** 2026-11-24
- **Deciders:** Owner instruction for round G1 of epic #2042 ("Agent names of the roster are not
  personal data; they must stay clear in both A's and B's turns"); PRs #2190, #2193 and #2195,
  issues #2191 and #2192
- **Replaces:** exempting only the speaking agent's own names in its own turn (the first step, #2190)

## Context

The Privacy Shield masks detected person names before text reaches a model and restores them in
the answer. Agents are virtual employees with human-like names
([ADR-0012](0012-agents-are-virtual-employees.md)), so the detector tags them as persons. Live on
2026-11-23, an agent kept apologising for having introduced itself by its own name: the shield had
masked that name in its recalled context. The same masking hid one agent's name from another in a
consultation and from background memory jobs. An exemption opens the opposite gap: an agent named
like a colleague would let that colleague's name reach the model in clear.

Which names may stay clear, and who wins when an agent and a person share one?

## Considered Options

- **A — Exempt the roster's agent names in every turn and job, exact match only, with a veto from
  the names of active users:** one rule for turns and jobs that fixes self-naming, consultations
  and jobs together; the widest exemption, so the namesake residual reaches every agent.
- **B — Exempt only the speaking agent's own names in its own turn:** the narrowest exemption and
  the first step taken, but lost because a consulted colleague's name and background jobs stay
  masked.
- **C — Exempt agent names only in consultations:** narrow, but lost because jobs would need to
  know which agent a text belongs to, and the paths would be inconsistent.

## Decision

Chosen option: **A**, because an agent must be able to name itself and its colleagues, and the
rule stays deterministic and fails safe: when in doubt, a person's name is masked.

The names of every existing agent, enabled or not, are published to the Privacy Shield as the
kernel service `agentNames@1`; deleted agents drop out, so their names are masked again. A
detected name stays clear only when it equals an agent's name exactly; partial names and
possessives stay masked, and the administrator's deny-list always wins. A name that any active user
bears (`humanNames@1`) is never exempt: the human wins. When the roster is unknown (not yet
loaded, failed to load, service missing), nothing is exempt, and a turn reads the roster once, so
a change mid-turn cannot unmask what it already masked. Every turn and every background job applies
the same rule. Exempt names are not booked in the privacy receipt.

## Consequences

- 🟢 **Good:** Agents name themselves and each other correctly; consultations and memory jobs keep
  agent names as written, while humans in the same text stay masked.
- 🔴 **Bad (accepted residual):** A person without an idaria login (an Odoo partner, a customer, a
  directory person) who bears an agent's name exactly is unmasked in every agent's turns and in the
  jobs.
- 🔴 **Bad (accepted residual):** Only active users veto; a disabled colleague's name is no longer
  protected by the veto.

## Rules

The rules that implement this decision: [AGT-27](../areas/agent-model.md#agt-27),
[PRV-11](../areas/privacy-receipts.md#prv-11), [PRV-33](../areas/privacy-runtime.md#prv-33).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
