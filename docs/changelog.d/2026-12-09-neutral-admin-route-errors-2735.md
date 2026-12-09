### Fixed — further routes answer an unexpected error with its code and a neutral text (#2735, 2026-12-09)

Follow-up to #2734. When a database, store or vault call fails, these routes now answer their
stable code and one of the fixed texts of `answerInternalError`; the cause goes to the server log
under the same code: duplicates, inconsistencies, topics, bulk promotion, profiles (with bundle
import and the per-plugin result of a profile apply), execution, triggers, agents, channels,
default agents, agent builder, chat sessions, model work, skill promotion, agent priorities,
graph lifecycle, the dev graph, routines, credential asks, datasets, CLI backends, plugin builder
(drafts, install, clone, preview with its chat stream), memory promotion and memory purge. The
same holds for a transcription or embedding provider switch that fails outside the provider
itself, the plugin connection check, the update confirmation and the MCP OAuth callback page. The
log line now also names the route, the stack frames and the kind of the underlying error.

Response shapes stay; routes that answered only `error` now also carry `code`. New codes:
`agent_priorities.read_failed`, `agent_priorities.write_failed`, `agent_priorities.delete_failed`,
`graph_lifecycle.read_failed`, `graph_lifecycle.run_failed`, `dev_graph.read_failed`,
`providers.oauth_store_failed` (the provider approved the sign-in, storing the tokens failed; a
refusal by the provider keeps `providers.oauth_poll_failed`), `teams_uninstall_failed` (the
connector's answer when removing an agent from a team or chat) and
`mcp_oauth_registration_failed` (the provider's registration endpoint gave no answer).

Changed statuses:

| Case | Before | Now |
|---|---|---|
| Unexpected failure while a memory purge is previewed or planned | 400 | 500 |
| MCP discovery fails outside the connection itself | 502 | 500 |
| OAuth tokens of an approved provider sign-in cannot be stored | 502 | 500 |
| Manifest preview of an incomplete draft; the message lists the fields | 500 | 422 |
| Install review fails for a reason outside the draft | 422 | 500 |
| Bundle import with a file the profile storage refuses; code and text of the rule | 500 | 400 |
| Promotion of a skill with malformed `requiredCapabilities` | 500 | 409 |
| The connector cannot remove an agent from Teams | 500 | 502 |
| MCP authorization of a server without OAuth / with an unreachable registration endpoint | 500 | 422 / 502 |

Unchanged: typed errors with their own code, provider and connection answers, and what the
operator's own plugin draft reports when it is built or started (without the server path). The
test `routeErrorTextGuard.test.ts` searches `src/routes` for a 5xx answer built from a caught
error and fails on any place outside its list of exceptions, each with a reason. The plugin guides
now say that texts shown to operators carry no secrets, tokens or stored values.
