# 0428 — Automatic memory is a per-agent switch, read live before every write, fail closed

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5, issue #2582: "Schalter pro Agent"); implementation decisions by
  the idaria Factory on the owner's mandate
- **Supersedes:** none
- **Refines:** [ADR-0190](0190-memorable-knowledge-promotion-and-merge-lifecycle.md) (live and
  bulk promotion), [ADR-0116](0116-context-memory-modes-and-tiers.md) (per-agent memory
  settings)

## Context and Problem Statement

Several writers put what a turn said into an agent's long-term memory without anyone asking.
The main two:
**fact extraction** (a model distils subject–predicate–object facts from the turn and the
graph stores them as `Fact` nodes) and **auto-promotion** (a significant turn becomes
memorable knowledge, live per turn and retrospectively through bulk promotion, ADR-0190).
Both read the answer, and fact extraction also reads the tool digest, so content an agent
fetched with a tool — a customer record, an HR detail — can end up in memory. Instructions in
the agent's prompt do not bind these writers: they run outside the agent's model call. An
operator who deploys an agent on data that must not be remembered has no way to stop them.
How does an operator turn automatic memory off for one agent, and what holds when the
setting cannot be read?

## Decision Drivers

- The control must hold where the write happens, not depend on what the model was told.
- Existing agents keep today's behaviour until an operator changes it (no flag day).
- A switch that cannot be read must never be read as "on" — this is a privacy control.
- A flip must take effect for the next write, including writes that run after the turn
  (fact extraction is fire-and-forget; a verifier commits a deferred row later).
- Deliberate memory stays possible: a person saving a turn, the agent's own `memory` tool.

## Considered Options

- **A — A boolean column per agent, read live by the kernel right before every automatic
  write; anything but an explicit `true` is off.**
- **B — The same column, snapshotted into the agent's runtime config at build time and
  applied after a registry rebuild** (the pattern of `context_memory` and `fast_lane`).
- **C — An instance-wide setting** (`capture_level`, `KG_ACL_AUTO_PROMOTE`) only.
- **D — Prompt rules / a skill that tells the agent what not to remember.**

## Decision Outcome

Chosen option: **A**.

- **Setting.** `agents.auto_memory BOOLEAN NOT NULL DEFAULT TRUE` (migration 0145). `TRUE`
  for every existing and new agent keeps today's behaviour. The operator reads and sets it at
  `GET`/`PUT /api/v1/operator/agents/:slug/auto-memory` (`{ enabled }`, strict body,
  `expected_revision` under the `auto_memory` resource of ADR-0277). A change is audited
  (`agent.auto_memory_change`, `[security-audit]` log line). Its own endpoint, not a field of
  `PATCH /:slug`, for the reason ADR-0116's route gives: an unrelated edit must not carry a
  privacy switch along.
- **What the switch covers.** Every automatic write of a turn's content into long-term
  memory, at the place it happens:
  1. **The turn record** (`TurnRecordWriter.writeRow`): with the switch off the turn is
     written `tailOnly` (the existing flag of the capture filter): the conversation keeps it as
     its tail, but it gets no embedding, no entity anchors, no cross-session recall, and live
     and bulk promotion never pick it (both already exclude `tailOnly` turns). So a turn written
     while the switch was off stays out of memorable knowledge even after the switch is turned
     back on — the decision that applied when the turn was written governs it.
  2. **Fact extraction** (`TurnRecordWriter.startFactExtraction`).
  3. **Live auto-promotion** (`Orchestrator.maybePromoteTurn`).
  4. **MCP → knowledge-graph ingestion** (epic #459): a tool result of an ingest-flagged MCP
     server is stored as memorable knowledge only while the switch reads on.

  Every turn path writes through these: the buffered turn (channels, routines, triggers), the
  streamed web-chat turn, the verifier's commit-on-delivery and the CLI runtime's record. Two
  writers of turn rows outside that path follow the same rule: a fast-lane answer and the
  utterances of a transcribed recording (`transcribe_recording`, switch read once per
  recording) are written tail-only while the switch is off. A row written tail-only gets no
  fact extraction, even if the switch is turned on before the extraction starts. A session
  summary of the briefing over tail-only turns is tail-only too, and the
  `query_knowledge_graph` tool leaves tail-only turns out when it reads another
  conversation (`session_summary`, `list_sessions`), as every turn search already does.
  `TurnIngest.tailOnly` is a privacy rule since this ADR: a graph backend must honour it.
- **Read live, right before the write.** The orchestrator asks `memoryExtractionAllowed()`
  for its agent each time — for the row before it is handed to the session logger; for fact
  extraction after the identity guard kept the answer and before the extraction model sees the
  turn; for auto-promotion after the existing checks and before the first graph query; for MCP
  ingestion before the memorable is created. The kernel's reader is
  `ConfigStore.readAutoMemory(slug)`, one column of the live agent row, read by slug. No cache.
- **Fail closed.** Only an explicit `true` lets a write run. No reader (a host without a
  database), no live agent row (the registry-less `default` bundle, a deleted agent), a
  non-boolean value, a failing query and a gate that throws all count as off; an unreadable
  switch is logged. An `Orchestrator` constructed without the gate writes nothing to memory
  and its turns are tail-only.
- **Bulk promotion is not gated by the current switch.** It is the operator's explicit act
  over stored turns and already skips `tailOnly` turns, so turns written while the switch was
  off are never candidates. Turns written while it was on stay eligible after it is turned
  off. A gate by the current switch was built and dropped in review: the one `mayPromote`
  contract retires every refused candidate, so an unreadable switch or a legacy turn without
  an agent would have been retired for good, under the wrong reason.
- **What stays.** The transcript under `/memories/sessions` (the conversation's history,
  governed by context memory, ADR-0116, and the purge, ADR-0120); the save-as-memory excerpt
  offered to a person (a suggestion; saving is the person's act) and a manual save; the
  agent's `memory` tool (the agent's deliberate act, under ADR-0033 and the discretion rule);
  plugins writing through their own bounded services (ADR-0044, ADR-0256), governed by their
  grants.
- **Known residuals, not covered here (follow-ups):** the scratch reaper, which turns an
  agent's aged `memory`-tool notes into memorable knowledge; the plan-runner's step summaries
  (first 200 characters of a tool result, stored with the plan, not recalled into prompts);
  the opt-in startup backfill (`BACKFILL_AT_STARTUP`), which replays session transcripts into
  the graph without the tail-only mark. Each needs the switch read in its own package.
  *Update 2026-12-09 (#2610, #2611, #2612): all three are closed under this decision, no
  residual of this list is left.* The scratch reaper reads the switch live per agent before a
  run (`orchestrator-extras/src/agentAutoMemory.ts`, fail closed); off, the notes stay notes
  and nothing of that agent is due. A plan step's `resultSummary` keeps result text only while
  the turn's agent's switch reads on: the kernel holds it at the bounded `knowledgeGraph@1`
  the plan runner writes through (`src/platform/planStepEvidence.ts`), so the plugin contract
  is unchanged; off, a step keeps the tool name (`<tool>:`) and its status. The session
  transcript marks a tail-only turn (`<!-- tail-only -->`), and the startup backfill replays it
  tail-only; transcripts written before the mark existed carry none and replay as before.
- **Consultation.** Unchanged: a consulted agent B runs without a session scope and writes
  nothing (ADR-0018); A's turn follows A's switch.

### Consequences

- 🟢 **Good:** An operator can deploy an agent on sensitive tool data and be sure the kernel
  does not distil it into memory or recall it in another conversation, whatever the prompt
  says.
- 🟢 **Good:** A flip holds for the very next write, including a deferred one; there is no
  rebuild window in which the old value still applies.
- 🟢 **Good:** Every existing agent behaves as before.
- 🔴 **Bad:** Off also means the agent no longer finds its earlier answers from other
  conversations (cross-session recall); the current conversation keeps its tail.
- 🔴 **Bad:** One extra indexed read by slug per automatic write (at most a few per turn).
- 🔴 **Bad:** A host without a database (in-memory development) remembers nothing and writes
  tail-only turns; a failing read does the same for that write. Both are the fail-closed choice.
- ⚪ **Neutral:** The switch governs writes, not what is already stored. Facts and memorable
  knowledge written before the switch went off stay until purged (ADR-0120, ADR-0186).
- ⚪ **Neutral:** Fact extraction reads the switch before its model call and writes after it;
  a flip during those seconds does not stop that one write.

## Pros and Cons of the Options

### A — Column, read live, fail closed

- 🟢 Holds at the write; no stale snapshot; unreadable = off.
- 🔴 A database read per write.

### B — Column, snapshotted at build time

- 🟢 No per-write read; the established pattern for runtime behaviour switches.
- 🔴 A deferred extraction runs on the orchestrator built before the flip; between flip and
  rebuild the old value applies. "Cannot be read" collapses into the build-time default.

### C — Instance-wide setting only

- 🟢 Exists already for auto-promotion.
- 🔴 All or nothing; an operator cannot keep memory for the general assistant and switch it
  off for the HR agent. Fact extraction has no such setting.

### D — Prompt rules

- 🟢 No code.
- 🔴 Does not bind writers that run outside the agent's model call — the reason for #2582.

## More Information

- Issue #2582. Code: `middleware/packages/harness-orchestrator/src/autoMemoryGate.ts`
  (gate), `turnRecordWriter.ts` (row stamp, fact extraction), `sessionLogger.ts`
  (`tailOnly` to the graph), `orchestrator.ts` (`maybePromoteTurn`, MCP ingestion),
  `buildOrchestrator.ts` (`readAutoMemory` → gate), `registry/configStore.ts`
  (`readAutoMemory`), `src/routes/operatorAgents.ts` (`/auto-memory`). Migration
  `middleware/migrations/0145_agent_auto_memory.sql`.
- Tests: `test/autoMemoryGate.test.ts`, `test/orchestrator/autoMemorySwitch.test.ts` (every
  turn path, off and on), `test/agentAutoMemory.pg.test.ts`, route cases in
  `test/operatorAgentsRouter.test.ts`.
- Operator UI: agent settings in `byte5ai/idaria-admin`, shipped through the `admin-ui.json`
  pin (ADR-0364).
