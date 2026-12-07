### Fixed — stdio MCP config: per-argument values, fail closed, import check (#2529–#2532, ADR-0402) (2026-12-07)

Follow-ups to the stdio config check (#2414, ADR-0402). Config values are now substituted
into a stdio command line after it is split into arguments (`McpServerConfig.argv`, built by
`mcpRowToConfig`), so a value with spaces, quotes or shell characters stays one argument and
can no longer change how the command is split (#2531). When the environment of a stdio
server's config cannot be resolved (a Vault read fails), the connect fails with
`config_env_unavailable` before anything starts, instead of starting the process without
those variables; the cause is logged, Discover answers `502 mcp_discover_failed` with the
code, a tool call returns a failed outcome (#2530). Marketplace import runs the ADR-0402
schema check on a stdio entry's environment variables and refuses a reserved or malformed
name with `422 invalid_mcp_config_schema` (`code`, `key`) before anything is stored; the
registry self-heal of old imports does not store a refused schema (#2532). The MCP server
node gains `refusedEnvKeys` (`[{ key, reason: 'reserved' | 'invalid' }]`, empty for
http/sse), so the operator UI can name the key that keeps a server from starting (#2529;
the UI part follows in idaria-admin). No migration, no new environment variable.
