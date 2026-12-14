-- The agent runtime's names inside stored routine run traces (hard cut,
-- docs/upgrading.md).
--
-- `routine_runs.run_trace` holds the `RunTrace` (@idaria/plugin-api) of a
-- routine run as it was written, and the run-detail route returns it as
-- stored. Two names in it said "orchestrator":
--
--   1. the key of the tool calls the runtime issued itself. It is
--      `agentToolCalls` now;
--   2. the `agentContext` of each of those calls, which names who called the
--      tool. The runtime's own value is `agent-runtime` now. A helper's calls
--      (`agentInvocations[].toolCalls[]`) carry the helper's name and stay.
--
-- Without this a client that follows the rename finds no tool calls on any
-- run stored before the update.
--
-- Idempotent: only traces that still carry the old key or the old value are
-- touched. A trace that somehow carries both keys keeps the new one.

UPDATE routine_runs
   SET run_trace = CASE
         WHEN run_trace ? 'agentToolCalls' THEN run_trace - 'orchestratorToolCalls'
         ELSE (run_trace - 'orchestratorToolCalls')
              || jsonb_build_object('agentToolCalls', run_trace -> 'orchestratorToolCalls')
       END
 WHERE jsonb_typeof(run_trace) = 'object'
   AND run_trace ? 'orchestratorToolCalls';

UPDATE routine_runs
   SET run_trace = jsonb_set(
         run_trace,
         '{agentToolCalls}',
         (SELECT COALESCE(jsonb_agg(
                   CASE
                     WHEN jsonb_typeof(call) = 'object' AND call ->> 'agentContext' = 'orchestrator'
                       THEN jsonb_set(call, '{agentContext}', '"agent-runtime"'::jsonb)
                     ELSE call
                   END ORDER BY position), '[]'::jsonb)
            FROM jsonb_array_elements(run_trace -> 'agentToolCalls') WITH ORDINALITY AS calls(call, position)))
 WHERE jsonb_typeof(run_trace) = 'object'
   AND jsonb_typeof(run_trace -> 'agentToolCalls') = 'array'
   AND EXISTS (
     SELECT 1 FROM jsonb_array_elements(run_trace -> 'agentToolCalls') AS call
      WHERE jsonb_typeof(call) = 'object' AND call ->> 'agentContext' = 'orchestrator'
   );

-- rollback: the same two statements with the key names and the two values swapped.
