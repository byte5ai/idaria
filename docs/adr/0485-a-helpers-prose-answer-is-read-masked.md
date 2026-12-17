# 0485 — A helper's prose answer reaches the agent's model masked, not as a digest

- **Date:** 2026-12-17
- **Deciders:** idaria maintainers
- **Replaces:** for a helper's prose answer, interning it whole like any tool result
  ([ADR-0094](0094-privacy-shield-data-plane-boundary.md))

## Context

A helper is a sub-agent the agent asks through a tool. Its model runs behind the same turn's
Privacy Shield as the agent's: every result it fetches is interned, so it reads digests, and its
answer is prose it wrote from them. The data-plane boundary handed that prose to the agent's model
like any tool result, as an identity-free digest. The agent could then not read what its helper
said, including what it could not do: a helper without web search answered from model knowledge and
said so, and the agent told the user it had searched the web. A lead already reads a team member's
answer masked ([ADR-0384](0384-an-agent-may-lead-a-team-of-agents.md)).

Should the agent's model read what its helper wrote, and at what privacy cost?

## Considered Options

- **A — Masked reading:** the agent's model reads the answer as written, with the shield's
  free-text detectors replacing every hit irreversibly; interned whole when the shield cannot vouch
  for the text.
- **B — Intern the answer whole (the earlier behaviour):** no detector decides anything, but the
  agent works blind on its own helper's words and passes unchecked text off as a search result.
- **C — Pass the answer raw:** the helper's model saw no raw value it could repeat, but a value
  the person typed, or a bypassed tool's result, could reach the agent's model unmasked.

## Decision

Chosen option: **A**, because it lets the agent read its helper the way a lead reads a member,
with the same fallbacks.

Under a Privacy Shield, a helper's prose answer reaches the agent's model with every hit of the
shield's free-text detectors (identity patterns, the administrator's deny-list, the name detector
when wired) replaced by a typed marker. The answer is interned whole when the shield cannot vouch
for it: it is too long, the shield cannot redact, or a detector is missing; and when it is not
prose, such as a kernel directive or connect-prompt markup the call did not produce. A helper that
interned a dataset is still bridged by reference, and a helper that ran a bypassed tool still
passes its narration as before; the subscription CLI path has neither, so it reads every helper
answer masked. A top-level MCP grant, an agent consulted as a colleague and the deferred,
long-running form of a helper are not covered: the first two are no helper, and the deferred
helper's answer arrives detached from the turn whose shield it ran under.

## Consequences

- 🟢 **Good:** The agent knows what its helper found and what it could not do, and says so.
- 🟢 **Good:** One rule for both kinds of sub-agent answer, a member's and a helper's.
- 🔴 **Bad (accepted residual):** A name or value the detectors miss reaches the agent's model, as
  in a member's answer. Administrators keep the deny-list current when helpers handle names that
  must stay out.
- 🔴 **Bad (accepted residual):** The masking cannot be undone and no copy with the real values
  reaches the person, so an answer that quotes a masked value shows the marker.

## Rules

The rules that implement this decision: [AGT-187](../areas/agent-model-runtime-agent.md#agt-187),
[PRV-5](../areas/privacy-shield.md#prv-5), [TRN-39](../areas/turn-pipeline.md#trn-39).

## Changes
