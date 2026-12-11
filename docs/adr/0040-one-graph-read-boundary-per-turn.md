# 0040 — Private knowledge stays private: one graph read boundary per turn binds every read path

- **Date:** 2026-11-24
- **Deciders:** Owner decision of 2026-11-24 ("private knowledge always stays private"), recorded in
  #2206
- **Replaces:** read paths that each carried their own bound, or none, while only recall was bounded

## Context

Recall already bounded what a turn reads: per context-memory mode it passes the viewer, the agent,
the audience or the shared tier. The other read paths did not share that bound. The canary sweep
(ADR 0039) showed the knowledge-graph tool reading other agents' turns and other users' private
chats, the durable recall leg leaking private administrator notes into a context-bound room, neighbour
lookups and graph walks one or two hops out without an access check, and the process tools without
an agent or mode bound. An agent must get no other agent's memory.

Which rule binds every read path, and where does it live?

## Considered Options

- **A — One graph read boundary per turn:** derived once from the mode's recall rules and applied to
  every read path: the graph tool, plugin accessors, walks and process tools.
- **B — Patch each path with its own filter:** small, local changes; lost because this is how the
  gaps arose, and the rules drift between paths.
- **C — Restrict at the store, by tenant and agent only:** simple and central; lost because it
  cannot express users, audiences or the shared tier, so `members` and `enforce-strict` would still
  leak.

## Decision

Chosen option: **A**, because it is one rule instead of one per path, it follows the recall rules
that were already decided and tested, and inside a turn it fails closed: no boundary, no read.

What is true now: once a turn's memory is bound, the kernel derives one read boundary for it in
every context-memory mode. The turn sees its own agent's memory plus memories other agents shared
(`team` or `public`; no visibility counts as `team`), and only what the people reading may see. A
private or `shared:<x>` memory never reaches a turn read by someone who does not own it, nor a
context-bound `enforce-strict` turn. A turn without a user sees nothing in the graph. The graph
tool, plugin search, session reads, neighbour lookups and graph walks read through the boundary,
with one admit decision per kind of node; the process tools read only this agent's processes, and
a process the turn may not read answers like a missing one. A new read path gets the boundary, not
a new rule. Plugins reach the graph only through bounded service forms, which fail closed without
a boundary ([ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md)).

## Consequences

- 🟢 **Good:** The canary sweep has no known leaks left; its ordinary assertion guards every path.
- 🟢 **Good:** The same rule as recall, tested end to end.
- 🔴 **Bad (accepted residual):** Users lose cross-agent and cross-user search through the graph
  tool (the tool tells the model why), and the knowledge-graph side panel shows fewer nodes.
- 🔴 **Bad (accepted residual):** Web chat sessions without an owner stay a residual.
- 🔴 **Bad:** The change touched the tool, the plugin context, the stream and the process tools at
  once; a nested scope that rebuilds the turn context must carry the boundary along.

## Rules

The rules that implement this decision: [MEM-34](../areas/memory-recall.md#mem-34),
[TRN-2](../areas/turn-pipeline.md#trn-2).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
