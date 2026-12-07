### Security — `ctx.tools.invoke` runs a tool only inside a grant (2026-12-07)

A plugin's `ctx.tools.invoke` ran any handler of the kernel-wide tool registry without a
grant check, so the grant model of ADR-0016 and ADR-0366 did not hold on that path (#2417).
The accessor now decides per call ([ADR-0393](../adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
`middleware/src/platform/toolInvokeGrant.ts`): the plugin's own tool always runs; a call that
runs for an agent is covered only by what that agent itself may call (`Orchestrator.isToolGranted`,
base-only for the instance default); a call that runs for no agent reaches a kernel capability
only when the plugin's manifest lists it under the new key `permissions.kernel_capabilities`,
and another plugin's tool only when that plugin is in `depends_on`. A refused call rejects with
`ToolInvokePermissionError` and never reaches the handler. No plugin kind is exempt (owner
decision 2026-12-07).

A call runs for an agent when the turn names it, when kernel code states it (the fast lane's
wrapper now does, through `actingAgent` in `@idaria/orchestrator`), or when a system module
names it: `ctx.tools.invoke(name, input, { agentId })`, new in `@idaria/plugin-api` 1.118.0.
Only a plugin whose installed manifest says `kind: system-module` may name an agent.

What an operator notices: nothing for the built-in modules. **The canvas helper
`ui-orchestrator` (`idaria-ui-support`) needs its version built for plugin-api 1.118.0**; an
older one loses the canvas fast path, refresh, row details and native deterministic actions,
and the kernel logs once per plugin `ran '…' through ctx.tools.invoke without naming the agent
it acts for`. The new plugin version also runs on an older kernel, so it can be installed
first (`docs/upgrading.md`). A third-party capability plugin that ran another plugin's tool or
a kernel capability from a job or a route without declaring it is refused; none of the
published plugins does.

No migration, no new environment variable. `permissions_summary.kernel_capabilities` is new in
the plugin detail payload; the install dialog in `idaria-admin` does not list it yet.
