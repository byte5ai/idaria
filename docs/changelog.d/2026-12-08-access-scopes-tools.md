### Added — the kernel checks access scopes on tool calls (ADR 0424, part 2) (2026-12-08)

A tool registered with `accessScope` now runs only for people who hold the scope, and what it
returned keeps the scope. `ctx.accessScopes` is published (the one feature test, plugin-api
1.130.0).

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
- **Teams administrators in turns:** `TurnOrigin.entraTenantId` (`@idaria/channel-sdk` 0.3.31),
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
- **Kernel records only:** the audience of a call and the check that decides it are no longer
  kept under a global key; the public tool server states an API-key run itself; every trigger creator states the
  originator (kernel jobs none), the originator columns accept only an object or NULL, and a
  revoked or expired key originates nothing, nor does an account that no longer stands or a
  Teams person the directory no longer lists as active. A workflow run is driven outside the
  agent turn it was started from. A group conversation is never read by one person,
  and Entra ids count only in their GUID form. Whether a written turn is session continuity only
  is decided from the state of the turn being written, and no fact extraction learns from a
  scoped turn. An uploaded plugin that is not a channel
  gets the `turnContext` service read-only (no `run*`, no label state) — a control against
  honest over-reach under ADR-0411, not a boundary against plugin code.
- **Consent view without a database:** the grants view says `access_scopes_unavailable: true` when
  no bindings can be kept (no database), so the panel locks editing instead of offering a save
  that answers 503 `runtime.access_scopes_unavailable`.

Migrations: core **0147** (`agent_triggers.originator`), routines **0014**
(`routines.originator`, `routine_runs.access_scoped`). `@idaria/plugin-api` 1.130.0 (no type change), `@idaria/channel-sdk`
0.3.31 (additive). No new environment variable.
