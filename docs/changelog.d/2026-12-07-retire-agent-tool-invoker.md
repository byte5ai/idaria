### Changed — `agentToolInvoker@1` is retired (#2508, ADR-0393, ADR-0366) (2026-12-07)

The kernel half of the canvas' deterministic actions checked a tool against the instance
default agent. Since ADR-0366 that agent holds the base modules only, so the service ran no
plugin tool and `hasStream` was always `false`. ADR-0393 gives system modules the supported
path, `ctx.tools.invoke(name, input, { agentId })`, checked against the agent the action runs
for; `ui-orchestrator` 0.6.0 uses it. The service is no longer published; the Conductor's
action steps keep their own call through `platform/pluginToolInvoker.ts`. A facilitator cannot
be the instance default (route `archetype_not_default`, trigger
`agent_default_entries_not_facilitator`, archetype fixed at creation), so the service never
answered by a facilitator's rule. Upgrade note in `docs/upgrading.md`. No migration, no new
environment variable.
