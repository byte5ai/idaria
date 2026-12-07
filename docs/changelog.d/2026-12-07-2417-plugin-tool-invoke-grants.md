### Security — `ctx.tools.invoke` runs a tool only inside a grant (2026-12-07)

A plugin's `ctx.tools.invoke` ran handlers of the kernel-wide tool registry without a grant
check, so the grant model of ADR-0016 and ADR-0366 did not hold on that path (#2417). The
accessor now decides per call ([ADR-0393](../adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
`middleware/src/platform/toolInvokeGrant.ts`): the plugin's own tool always runs; a call that
runs for an agent is covered only by what that agent itself may call (`Orchestrator.isToolGranted`,
base-only for the instance default); a call that runs for no agent reaches no kernel tool, and
another plugin's tool only when that plugin is in `depends_on`. The kernel tools bound to one
agent (question cards, calendar, roster, graph) never run through this accessor. A refused
call rejects with `ToolInvokePermissionError` and never reaches the handler. No plugin kind is
exempt (owner decision 2026-12-07).

A call runs for an agent when it runs inside a turn that agent's orchestrator opened, when
kernel code states the agent (the fast lane's wrapper, through `actingAgent` in
`@idaria/orchestrator`), or when a system module names it:
`ctx.tools.invoke(name, input, { agentId })`, new in `@idaria/plugin-api` 1.118.0. Only a
plugin whose installed manifest says `kind: system-module` may name an agent.

The kernel decides on its own facts. The orchestrator seals each turn it runs
(`sealAgentTurn`, `TurnContextValue.agentTurn`); the plain `agentSlug` field of a turn scope
is not read for this decision. The services `nativeToolRegistry` and `orchestratorRegistry`
are resolved, replaced and published by bundled modules only.

What an operator notices: nothing for the built-in modules. **The canvas helper
`ui-orchestrator` (`idaria-ui-support`) needs its version built for plugin-api 1.118.0**; an
older one loses the canvas fast path, refresh, row details and native deterministic actions,
and the kernel logs once per activation `ran '…' through ctx.tools.invoke without naming the
agent it acts for`. The new plugin version also runs on an older kernel, so it can be
installed first (`docs/upgrading.md`). A third-party plugin that ran another plugin's tool
from a job or a route without `depends_on`, ran a kernel tool there, or resolved one of the
two services is refused; none of the published plugins does.

No migration, no new environment variable.
