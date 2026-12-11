-- The agent runtime's names in the knowledge-graph series (hard cut).
--
--   1. `token_usage.source` is the logical origin of a model call. The
--      agent's own loop recorded the former word for the runtime; the kernel
--      now writes `agent-runtime`. Without this the usage page would show the
--      history of the same source under two names.
--   2. A top-level tool call of a run is a `ToolCall` node whose
--      `agentContext` property names who called it: a helper's name, or the
--      runtime itself. The runtime's value moves the same way, so an old run
--      does not show its own tool calls as those of a helper with that name.
--   3. Graph nodes that quote a file of the per-agent private memory tree in
--      a property (`/memories/orchestrators/<slug>/…`) follow the tree to
--      `/memories/private/<slug>/…` (core migration 0162 moves the files).
--
-- Idempotent: only rows that still carry an old value are touched.

UPDATE token_usage
   SET source = 'agent-runtime'
 WHERE source = 'orchestrator';

UPDATE graph_nodes
   SET properties = jsonb_set(properties, '{agentContext}', '"agent-runtime"'::jsonb)
 WHERE type = 'ToolCall'
   AND properties->>'agentContext' = 'orchestrator';

UPDATE graph_nodes
   SET properties = replace(properties::text, '/memories/orchestrators/', '/memories/private/')::jsonb
 WHERE properties::text LIKE '%/memories/orchestrators/%';

-- rollback:
--   UPDATE token_usage SET source = 'orchestrator' WHERE source = 'agent-runtime';
--   UPDATE graph_nodes SET properties = jsonb_set(properties, '{agentContext}', '"orchestrator"'::jsonb)
--    WHERE type = 'ToolCall' AND properties->>'agentContext' = 'agent-runtime';
