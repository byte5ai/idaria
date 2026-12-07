### Fixed — workforce plan: correction issues are data, every run is audited (#2534, #2533) (2026-12-07)

The correction round of the workforce planner sends the check issues of the previous answer
inside its own `<workforce_data_…>` block (`previous_answer_issues`); only the fixed
instruction stays outside. Issue messages quote plan values that may come from third-party
inventory texts, so they are data like the inventory and the request. The audit entry
`workforce.plan_generate` is now also written for runs that are aborted (client left,
operator job cancelled or out of time, planner timeout) or fail: `outcome`
(`generated`/`aborted`/`failed`), `error_code` and `attempts` (model calls started), next to
the model and the prompt's length and SHA-256 as before; the prompt text stays out.
