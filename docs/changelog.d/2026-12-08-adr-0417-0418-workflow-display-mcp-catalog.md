### Docs — ADR 0417 (workflow display and typed action results) and ADR 0418 (curated MCP catalog, per-tool plugin grant) (2026-12-08)

Two proposed records for the first production workflow ("request missing Pleo receipts"), text
only, no code. ADR 0417: optional display fields on the workflow graph (`step.label`,
`step.description`, `step.phase`, `graph.phases`) that the engine never reads; a plugin action
that declares `output_schema: "workflowActionResult@1"` returns a typed result (`summary`,
`items` with a closed status list and `history`, `messages`), bounded to 256 KiB, kept in the
step log and read through its own paged route, while the run context gets only `counts` and
`mode`; person fields leave a run after `graph.retention.personalDataDays` (1 to 365, default
90) and the numbers stay; the user purge of ADR 0186 gains the step log as a layer. ADR 0418:
remote MCP servers are offered from a curated catalog that lives only on the Hub
(`/registry/mcp-catalog.json` on `registry.idaria.ai`, no copy in the core) and is confirmed
against the server's metadata (RFC 9728/8414) before it is shown as checked; a five-step
connect wizard whose test route calls only the entry's reading test tools; a plugin's MCP
grant names tools on the grants surface of ADR 0407, and a `plugin_only` server is closed to
agents and to direct `mcp:<server>:*` actions; new setting type `mcp_server`. Rejected options
are recorded in both. No migration and no environment variable in this change (reserved for
the implementing changes: Conductor 0018, Core 0141).
