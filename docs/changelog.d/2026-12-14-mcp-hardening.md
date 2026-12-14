### Fixed — MCP: Builder pool closed on shutdown, guard fails closed, spawn rechecks env keys (2026-12-14)

The kernel shutdown now also closes the admin router's own MCP pool (Discover, test call, Re-scan), so its stdio
children no longer outlive the kernel (#2903, MCP-3). When the MCP dispatch guard (scan verdicts, `plugin_only` reach)
throws, the call is refused with a fixed sentence and a log line instead of going through (#2911, MCP-46). At spawn, a
stored stdio config key with a value that is neither a variable name of the save pattern nor a `{placeholder}` of the
command line is refused, and the server list names it in `refusedEnvKeys` (#2906, MCP-21). Placeholder keys are still
passed to the child as before. Only rows saved before the save check can hold such a key; such a server stops starting
until the administrator removes the field.
