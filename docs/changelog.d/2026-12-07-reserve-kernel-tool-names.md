### Fixed — a plugin cannot take a kernel tool name (#2511, ADR-0393) (2026-12-07)

The kernel registers its own tools when the first agent is built and skips a name that is
already taken, so a plugin that activated earlier could register one of these names first and
the tool then counted as that plugin's. `ctx.tools.register` and `ctx.tools.registerHandler`
now refuse every kernel tool name (`KERNEL_NATIVE_TOOL_NAMES` and every classified kernel
tool, `src/platform/reservedKernelToolNames.ts`), also while it is still free; the plugin's
activation fails with `ReservedKernelToolNameError`, like a duplicate name, and the tools it
registered before are rolled back. Only the bundled module that provides the tool by design
still registers it (`memory` from `@idaria/memory` and `@idaria/memory-postgres`); the origin
comes from the catalogue, so an upload or local-dev package that reuses a bundled id is
refused. The Builder refuses the same names in a spec (`isReservedToolId`). The tools of
bundled plugins whose results the Privacy Shield hands over unmasked (`render_diagram`,
`create_xlsx`, `create_docx`) are reserved for their providers the same way, and the shield
applies that exemption only to a call the provider's own registration served
(`PLUGIN_PROVIDED_EXEMPT_TOOLS`, `isInternExemptCall(name, input, servedBy)`). No plugin in the
idaria repositories registers such a name. No migration, no new environment variable.
