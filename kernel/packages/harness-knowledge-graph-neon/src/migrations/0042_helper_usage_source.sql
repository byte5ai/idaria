-- ADR 0462 — the code says "helper": move the usage source labels.
--
-- `token_usage.source` is the logical origin of a model call. A helper run
-- recorded `sub-agent <name>`, the Agent Builder `sub-agent builder-<draftId>`
-- and its preview chat `sub-agent builder-preview-<…>`. The kernel now writes
-- `helper <name>`, `helper builder-<draftId>` and `helper builder-preview-<…>`,
-- and the usage page groups by these prefixes (`BUILDER_SOURCE_PREFIX` in
-- @idaria/usage-telemetry). Without this file the page would show the history
-- of one helper under two names.
--
-- The core counterpart is migrations/0153_agent_helpers.sql.
--
-- Idempotent: only rows that still carry the old prefix are touched.

UPDATE token_usage
   SET source = 'helper ' || substr(source, length('sub-agent ') + 1)
 WHERE source LIKE 'sub-agent %';

-- rollback: UPDATE token_usage SET source = 'sub-agent ' || substr(source, 8) WHERE source LIKE 'helper %';
