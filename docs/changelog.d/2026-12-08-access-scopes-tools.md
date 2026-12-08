### Added — the kernel checks access scopes on tool calls (ADR 0424, part 2) (2026-12-08)

A tool registered with `accessScope` now runs only for people who hold the scope, and what it
returned keeps the scope. `ctx.accessScopes` is published (the one feature test, plugin-api
PLUGIN_API_NEXT).

- **One call site:** the tool registry stores only a checking wrapper for a scoped tool, so the
  model's tool loop, the subscription-CLI loopback, the public tool server, `ctx.tools.invoke`,
  workflow actions and trigger data actions all run the check. A refusal is a fixed sentence as
  the tool result; the reason goes to the server log.
- **Whom a call is for:** the kernel records it when it opens an agent turn (web account,
  one-to-one sender, every member of a complete roster read again per call, the asking turn's
  readers for a consulted agent) or an entry point states its run: a routine (`schedule`), a
  trigger fired by time (`trigger`), a workflow (`workflow`), an API key (`api_key`). An
  unattended run holds a scope only when its originator does now; originators are recorded at
  creation (`routines.originator`, `agent_triggers.originator`, the workflow version's
  `published_by`, the key's account id). A trigger fired by an event has no originator yet and
  runs no scoped tool. Each unattended use writes `access_scope.unattended_use` first; without
  an audit store the call is refused.
- **Teams administrators in turns:** `TurnOrigin.entraTenantId` (`@idaria/channel-sdk` CHANNEL_SDK_NEXT),
  accepted from `teams` origins only. Until the Teams channel states it, a participant is never
  an administrator in a turn.
- **Results keep the scope:** an `access_scope` discretion label joins the turn. Answers and
  consultations reach only recipients who hold the scope (an unattended run's own destination
  excepted); with the label in the turn, every plugin and MCP tool call is an egress and passes
  only into a tool of the declaring plugin registered with the same scope; an orphaned label
  reaches administrators only; a scoped turn is stored in the knowledge graph as session
  continuity only, and a routine delivery that carried scoped data is never reused as
  conversation context (ADR-0279; `routine_runs.access_scoped`, web marker `accessScoped`).
  Scoped tools are refused inside workflow runs until a run's state carries labels. A canvas
  refresh re-runs tools through the check; the stored canvas tree is the canvas channel
  plugin's own storage, which the kernel does not label.

Migrations: core **0147** (`agent_triggers.originator`), routines **0014**
(`routines.originator`, `routine_runs.access_scoped`). `@idaria/plugin-api` PLUGIN_API_NEXT (no type change), `@idaria/channel-sdk`
CHANNEL_SDK_NEXT (additive). No new environment variable.
