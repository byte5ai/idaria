# 0428 — Automatic memory is a per-agent switch, read live before every write, fail closed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5, issue #2582: "Schalter pro Agent"); implementation decisions by
  the idaria Factory on the owner's mandate
- **Replaces:** —

## Context

Several writers put what a turn said into an agent's long-term memory without anyone asking: fact
extraction distils facts from the turn and its tool digest, and auto-promotion turns significant
turns into memorable knowledge, live and in bulk
([ADR-0190](0190-memorable-knowledge-promotion-and-merge-lifecycle.md)). So a customer record or
HR detail an agent fetched with a tool can end up in memory, and prompt instructions do not bind
these writers: they run outside the agent's model call. The control has to hold at the write, keep
existing agents unchanged, apply to the next write (even after the turn), and never read an
unreadable setting as "on".

How does an operator turn automatic memory off for one agent, and what holds when the setting
cannot be read?

## Considered Options

- **A — A per-agent setting, read live before every automatic write; anything but an explicit
  "on" is off.**
- **B — The same setting, snapshotted at build time** (the pattern of other runtime switches,
  [ADR-0116](0116-context-memory-modes-and-tiers.md)): lost because a deferred write keeps the old
  value until a rebuild, and "cannot be read" collapses into the build-time default.
- **C — An instance-wide setting only:** lost because it is all or nothing (memory for the
  assistant, none for the HR agent is impossible), and fact extraction has none.
- **D — Prompt rules or a skill:** lost because they do not bind writers outside the model call.
- **E — Also gate bulk promotion by the current switch:** dropped in review, because a refused
  candidate is retired for good, so an unreadable switch would retire turns under the wrong reason.

## Decision

Chosen option: **A**, because only a fresh check at the write, closed when unreadable, holds for
deferred writes and against any prompt.

Each agent has an automatic-memory switch, on by default. Operators set it on its own endpoint
(`/api/v1/operator/agents/:slug/auto-memory`, so an unrelated edit cannot carry a privacy switch
along); changes are audited. With the switch off, a turn is kept as the conversation's tail but
marked tail-only: no embedding, no entity anchors, no cross-session recall, never promoted, and the decision at write time governs that turn
for good. Fact extraction, live auto-promotion and MCP-to-graph ingestion run only while the switch
reads on, and every turn path writes through these gates, including fast-lane answers, transcribed
recordings, the scratch reaper, plan-step summaries and the startup backfill. Every graph backend
must honour the tail-only mark. The kernel reads the switch from the live agent row before each
write, uncached; anything but an explicit "on" counts as off. Bulk promotion stays the operator's
explicit act and skips tail-only turns. Outside the switch: the conversation transcript, a person's
save-as-memory or manual save, the agent's own `memory` tool, and plugins writing through their bounded services
([ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md)). A consulted agent writes
nothing ([ADR-0018](0018-consultation-instead-of-delegation.md)); the consulting agent's turn
follows its own switch.

## Consequences

- 🟢 **Good:** On sensitive tool data, no automatic kernel writer distils it into memory or recalls
  it in another conversation, whatever the prompt says.
- 🟢 **Good:** A flip holds for the very next write, including a deferred one.
- 🔴 **Bad (accepted residual):** Off also means the agent no longer finds its earlier answers from
  other conversations; the current conversation keeps its tail.
- 🔴 **Bad (accepted residual):** One indexed read per automatic write.
- 🔴 **Bad (accepted residual):** A host without a database remembers nothing and writes tail-only
  turns; a failing read does the same for that write (fail closed).
- 🔴 **Bad (accepted residual):** The switch governs writes, not what is stored: facts and
  memorable knowledge written before it went off stay until purged (ADR 0120, ADR 0186), and turns
  written while it was on stay eligible for bulk promotion after it is turned off.
- 🔴 **Bad (accepted residual):** A flip during a running fact extraction (read before its model
  call, written after) does not stop that write.

## Rules

The rules that implement this decision: [MEM-38](../areas/memory-recall.md#mem-38),
[PRV-28](../areas/privacy-tools.md#prv-28), [WUI-26](../areas/web-ui-agents.md#wui-26).

## Changes
