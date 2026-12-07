### Fixed — workforce plan: correction issues are data, every run is audited (#2534, #2533) (2026-12-07)

The correction round of the workforce planner sends the check issues of the previous answer
inside its own `<workforce_data_…>` block (`previous_answer_issues`); only the fixed
instruction stays outside. Issue messages quote plan values that may come from third-party
inventory texts, so they are data like the inventory and the request. The audit entry
`workforce.plan_generate` is now also written for runs that are aborted (client left,
operator job cancelled or out of time, planner timeout) or fail: `outcome`
(`generated`/`aborted`/`failed`), `error_code` and `attempts` (model calls started), next to
the model and the prompt's length and SHA-256 as before; the prompt text stays out.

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
