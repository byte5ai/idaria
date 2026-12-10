### Fixed — workforce plan: correction issues are data, every run is audited (#2534, #2533) (2026-12-07)

The correction round of the workforce planner sends the check issues of the previous answer
inside its own `<workforce_data_…>` block (`previous_answer_issues`); only the fixed
instruction stays outside. Issue messages quote plan values that may come from third-party
inventory texts, so they are data like the inventory and the request. The audit entry
`workforce.plan_generate` is now also written for runs that are aborted (client left,
operator job cancelled or out of time) or fail (planner timeout, model error, unreadable
answer, inventory or draft too large): `outcome` (`generated`/`aborted`/`failed`),
`error_code` and `attempts` (model calls started, `0` when none was made), next to the model
and the prompt's length and SHA-256 as before; the prompt text stays out.

### Fixed — plugin tabs load in Teams on the web (#2504) (2026-12-07)

The `frame-ancestors` list `withIframeSafeHeaders` sets for plugin pages under `/p/` lacked
`https://*.cloud.microsoft`, the domain Teams on the web (`teams.cloud.microsoft`), Outlook
and the Microsoft 365 app move to, so a plugin tab showed "refused to connect" there; desktop
Teams was not affected. The list now follows Microsoft's table for Teams tabs: Teams,
`*.cloud.microsoft`, `*.office.com`, `outlook.office365.com`, `*.microsoft365.com` (the
pre-release `outlook-sdf.*` hosts stay out). `@idaria/plugin-ui-helpers` 0.2.1; plugins run
against the host's copy (ADR-0405), so the kernel release fixes installed plugins without a
plugin update. The datasetCellCrypto tamper test flips bits in the decoded token instead of
its base64 text, which was flaky (#2505).

### Fixed — plugin `ctx.mcp` connects to http/sse servers like the runtime (#2543) (2026-12-07)

A plugin's `ctx.mcp` call built its connect config from the raw `mcp_servers` row, so
non-secret `{placeholder}` values were not filled into the endpoint and static headers of an
http/sse server: the call went to the unfilled template, and the connect guard checked the
template instead of the URL the runtime dials. The kernel's `mcp` host service now builds the
config from the stored row by server id with `mcpRowToConfig` (`pluginMcpConfig`), for every
transport (stdio argv as in #2531); the plugin supplies nothing but the id, and a missing or
disabled server is refused (`services/pluginMcpHostService.ts`). A row's `privacyBypass` stays
out of the plugin's config; it never decided a plugin call: the server flag covers that
server's own tools in a turn, and a plugin's `ctx.mcp` result follows the plugin's own
privacy mode (ADR-0092, owner decides).

### Docs — Hub publish path and "signed ZIP" wording (#2544) (2026-12-07)

`docs/creating-plugins.md` (§0, §8 and the reference list) pointed at `hub/app/api/publish/route.ts`
and `hub/.env.local`, a directory this repository does not have; the Hub lives in its own
repository `byte5ai/idaria-hub`, and the paths now say so. The ADR index row of ADR-0001 notes
that "signed" there means SHA-256-pinned: no publisher signature exists (the record's own
implementation note says the same; its body is unchanged).
