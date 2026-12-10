### Fixed — a plugin cannot take a helper or MCP tool name (#2554, ADR-0393) (2026-12-08)

Follow-up of #2511. Besides its fixed tool names, the kernel builds tool names at runtime and
skips a name that is already taken: the helper tools `ask_<slug>` with their deferred
`ask_<slug>_start` / `_status` / `_list`, and the MCP tools `mcp__<server>__<tool>`. A plugin
that registered such a name first took precedence over the kernel's tool. `ctx.tools.register`
and `ctx.tools.registerHandler` now refuse every name that starts with `ask_` or `mcp__`
(`RESERVED_KERNEL_TOOL_NAME_PREFIXES` in `src/platform/reservedKernelToolNames.ts`), for bundled
modules too, because none provides one; the Builder refuses the same names in a spec. The shape
is reserved rather than the live names, because which helpers and MCP servers exist changes at
runtime. No plugin in the idaria repositories registers such a name. No migration, no new
environment variable.
