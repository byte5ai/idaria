### Fixed — a plugin cannot take a kernel tool name (#2511, ADR-0393) (2026-12-07)

The kernel registers its own tools when the first agent is built and skips a name that is
already taken, so a plugin that activated earlier could register one of these names first and
the tool then counted as that plugin's. `ctx.tools.register` and `ctx.tools.registerHandler`
now refuse every kernel tool name (`KERNEL_NATIVE_TOOL_NAMES` and every classified kernel
tool, `src/platform/reservedKernelToolNames.ts`), also while it is still free; the plugin's
activation fails with `ReservedKernelToolNameError`, like a duplicate name. A bundled module
that provides the tool by design (`memory` from the memory providers) still registers it; the
origin comes from the catalogue, so an upload that reuses a bundled id is refused. No plugin
in the idaria repositories registers such a name. No migration, no new environment variable.
