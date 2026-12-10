### Conductor — a workflow starts when another workflow's run ends; `channel` and `agent` triggers are refused (ADR 0435, #2638) (2026-12-08)

A graph could declare the trigger kinds `channel`, `agent` and `workflow`, pass validation, be
published and never run. The `workflow` trigger now works: a run of a library workflow that ends
`completed` or `failed` starts every enabled library workflow whose active version declares
`{ kind: 'workflow', sourceWorkflows: [...] }` naming its slug, with optional `outcomes`
(default `completed`; `cancelled` starts nothing), `filter` and `pass` (at most 10 fields, scalars
only, never agent output or the transcript). The follow-up's context is exactly
`{ sourceRun, input? }` — ids, status, error code and category, never the source's context or
error message — and it runs as `triggerKind: 'workflow'` with nothing inherited. Version 1 is at
most once without a migration: the start's transaction takes `pg_advisory_xact_lock` on
(source run, target) and looks for a follow-up with that `triggerSource.sourceRunId`; an
evaluation lost to a process kill between the commit and the hook is not caught up. Bounds: no
cycle, depth 3, 60 starts per rolling hour per (source, target); a hit opens an incident on the
target (`trigger_cycle`, `trigger_chain_too_deep`, `trigger_rate_limited`, category `workflow`).
A chain that began with a message to a bot keeps that origin and runs only the addressed agent's
steps at every hop (ADR 0028/0127). The publish check refuses unknown, own and `eph-` slugs,
`pass` paths into a source's agent step and cycles (`workflow_trigger_cycle`) and warns on chains
longer than 3 (`workflow_trigger_chain_long`). **Behaviour change:** a new version with a
`channel` or `agent` trigger is refused with `unsupported_trigger_kind` (publish, templates,
builder `set_trigger`); stored versions stay readable. `@idaria/conductor-core`:
`DeclaredTriggerKind` (`TriggerKind` kept as deprecated alias), the trigger fields above and
`KnownRefs.workflowSlugs`; the kernel's run kind is now `RunTriggerKind`. No migration, no
plugin-api change. The Designer form for the new trigger follows in `idaria-admin`.
