### Changed — `agentToolInvoker@1` is retired (#2508, ADR-0393, ADR-0366) (2026-12-07)

The kernel half of the canvas' deterministic actions checked a tool against the instance
default agent. Since ADR-0366 that agent holds the base modules only, so no deterministic
action ran through it, and `hasStream` was always `false`. ADR-0393 gives system modules the
supported path, `ctx.tools.invoke(name, input, { agentId })`, checked against the agent the
action runs for. The service is no longer published, and its name is reserved
(`RETIRED_KERNEL_SERVICE_NAMES` in `pluginServiceGrants.ts`): `ctx.services.provide` refuses it
for every plugin, so `ui-orchestrator` versions before 0.6.2, which still fall back to it, get
`undefined` and never another plugin's implementation. The Conductor's action steps keep their
own call through `platform/pluginToolInvoker.ts`. A facilitator cannot be the instance default
(route `archetype_not_default`, trigger `agent_default_entries_not_facilitator`, archetype fixed
at creation), so the service never answered by a facilitator's rule. Upgrade note in
`docs/upgrading.md`. No migration, no new environment variable.
