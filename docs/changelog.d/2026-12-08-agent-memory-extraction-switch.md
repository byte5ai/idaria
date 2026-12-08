### Added — automatic memory is a per-agent switch (#2582, ADR-0428) (2026-12-08)

Fact extraction, auto-promotion and the MCP knowledge-graph ingestion wrote what a turn said —
including tool results — into an agent's long-term memory, and prompt rules did not stop them.
An operator now switches automatic memory off per agent: `agents.auto_memory` (migration 0145,
default `true`, so every agent keeps today's behaviour), `GET`/`PUT
/api/v1/operator/agents/:slug/auto-memory` (`{ enabled }`, `expected_revision`, audited as
`agent.auto_memory_change`). The kernel reads the column live right before each write
(`autoMemoryGate.ts`): with the switch off there is no fact extraction, no auto-promotion and
no MCP ingestion, and the turn is written tail-only (kept for the conversation, no
cross-session recall, never promoted later) — fast-lane answers, recording transcripts and
the briefing's session summary included. Anything but an explicit `true` — no agent row, a
failing read, no database — counts as off (fail closed). Session transcripts under
`/memories/sessions`, manual saves and the agent's `memory` tool are not affected. No new environment variable. The operator UI shows the switch in the agent's memory tab (idaria-admin#69, already in the admin UI pin).
