### Fixed — further routes answer an unexpected error with its code and a neutral text (#2735, 2026-12-09)

Follow-up to #2734. When a database, store or vault call fails, these routes now answer their
stable code and one of the fixed texts of `answerInternalError`; the cause goes to the server log
under the same code: duplicates, inconsistencies, topics, bulk promotion, profiles (with bundle
import and the per-plugin result of a profile apply), execution, triggers, agents, channels,
default agents, agent builder, chat sessions, model work, skill promotion, agent priorities,
graph lifecycle, the dev graph, routines, credential asks, datasets, CLI backends, plugin builder
(drafts, install, clone, preview), memory promotion and memory purge.

Response shapes stay; routes that answered only `error` now also carry `code`. New codes:
`agent_priorities.read_failed`, `agent_priorities.write_failed`, `agent_priorities.delete_failed`,
`graph_lifecycle.read_failed`, `graph_lifecycle.run_failed`, `dev_graph.read_failed` and
`providers.oauth_store_failed` (500: the provider approved the sign-in, storing the tokens
failed; a refusal by the provider keeps `providers.oauth_poll_failed`). Three statuses changed:
an unexpected failure while a memory purge is previewed or planned is a 500 instead of a 400, and
an MCP discovery that fails outside the connection itself is a 500 instead of a 502.

Unchanged: typed errors with their own code, provider and connection answers, and what the
operator's own plugin draft reports when it is built or started. The test
`routeErrorTextGuard.test.ts` searches `src/routes` for a 5xx answer built from a caught error
and fails on any place outside its list of exceptions, each with a reason. The plugin guides now
say that texts shown to operators carry no secrets, tokens or stored values.
