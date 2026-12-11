# 0005 — An agent's write is previewed and confirmed before it reaches a system of record

- **Date:** 2026-06-03
- **Deciders:** Core maintainers
- **Replaces:** —

## Context

Integrations started out read-only, but agents increasingly need to act in external systems: create
a page, update a record, post a comment. A model that decides to change a system of record carries
real risk: a hallucinated or misjudged write damages data no person meant to change. The drivers: a
person sees and approves a change before it applies; the default path commits nothing irreversible
on the model's say-so; read and write are a typed distinction in the contract, not inferred; the
same safety model holds for every write-capable integration; the agent says honestly that its result
is a proposal.

How should the platform expose write capability so that agents are useful and an erroneous write
cannot silently take effect?

## Considered Options

- **A — Two-phase confirm plus draft by default:** writes are typed in the integration contract; the
  agent first shows a preview of the exact change and sends it only after confirmation; where the
  target supports it, the write lands as an unpublished draft for human review.
- **B — Direct writes with a post-hoc audit log:** lost because the damage is done by the time a
  person looks, and undo is best-effort or impossible for some operations: the wrong default for
  systems of record.
- **C — No writes, stay read-only:** lost because it severely limits what agents can do and pushes
  every action back onto people.

## Decision

Chosen option: **A**, because it lets agents do useful work while keeping a human checkpoint before
anything changes a system of record, and degrades safely: even after confirmation a write prefers a
reviewable draft to a live publish where the target offers one.

What is true now: no agent-initiated write reaches a system of record before a person has seen a
preview of the exact change and confirmed it, and where the target has an unpublished state the
write lands as a draft. The write-capable integration plugins carry this flow; the kernel inserts no
confirmation step of its own. In the plugin contract a tool declares write capability, and a tool
without that declaration counts as read-only. Agent instructions and previews say the result is a
proposal or a draft. One exception holds: a file the sender hands over for exactly one record of
their own is attached without a separate confirm step
([ADR-0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md)), and
the CRM write tools follow the preview draft of ADR 0421. On the public MCP endpoint a
caller-supplied idempotency key gives a declared write tool process-local deduplication while its record is cached, which is 15 minutes with an eviction target of 1,000 records, where a call still running inside its window is never evicted and a failed call is not cached.

## Consequences

- 🟢 **Good:** No agent-initiated write reaches a live system without a person seeing the exact
  change first; where supported, the draft is a second, system-native safety net.
- 🟢 **Good:** Read and write are a typed distinction in the contract, so capability and auditing
  are explicit.
- 🔴 **Bad (accepted residual):** Every write takes at least two interactions: slower than a direct
  apply and unsuitable for high-volume autonomous changes.
- 🔴 **Bad (accepted residual):** Draft by default needs a target with an unpublished state;
  integrations to systems without one fall back to the confirm step alone.
- 🔴 **Bad (accepted residual):** The kernel does not enforce the flow across integrations; a
  write-capable plugin that skips preview and confirm is caught in review only.
- 🔴 **Bad (accepted residual):** The idempotency key is retry safety, not exactly-once: after a
  restart, on a second instance, or once the record expired or was evicted, the write runs again.

## Rules

The rules that implement this decision: [MCP-31](../areas/mcp-public.md#mcp-31),
[TRN-1](../areas/turn-pipeline.md#trn-1).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
