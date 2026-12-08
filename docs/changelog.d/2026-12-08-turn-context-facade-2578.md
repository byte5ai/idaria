### Added — `turnContext@1` is a contract: turn id, unattended mark and tool call from the kernel's record (ADR 0427, #2578)

A plugin that decides by the turn it runs in (first reader: the CRM write confirmation of
ADR 0421) had only the kernel's turn scope accessor to ask, handed out without a contract and
with `run`, so the values it read could be stated by plugin code. `@idaria/plugin-api` 1.126.0
adds `TurnContextService` with three read-only members: `turnId()`, `isUnattended()` and
`toolCall()` (agent slug, channel type, conversation id, caller principal). The kernel answers
them from its own record of the agent turn: `openAgentTurn` now takes the turn's id and tool
call context (`AgentTurnRecord`), stated by the in-process and the subscription-CLI turn at
their start and read by `kernelTurnRecord()`. A turn scope a plugin opens changes none of the
answers; it can only add the unattended mark. Outside an agent turn, after it ended, where
the kernel acts for another agent and in every handler a plugin starts through
`ctx.tools.invoke` there is no turn id, and a placeholder id of an entry point
(`http-chat-<scope>`) is never reported.

The service name is now decorated: no plugin provides or replaces `turnContext`. The object a
plugin resolves still carries the members of the turn scope accessor beside the three contract
members (`current`, `currentTurnId`, `run`), because `idaria-integration-odoo` 0.9.0 and the
bundled readers (knowledge graph, diagrams, orchestrator-extras, transcription adapter) use
them; they go in a follow-up once those readers ask the facade. Kernel reads are unchanged.
