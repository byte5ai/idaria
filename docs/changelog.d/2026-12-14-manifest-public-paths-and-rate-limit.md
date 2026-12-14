### Fixed — public-path cap refused at ingest, rate limit always shown (2026-12-14)

A plugin package that declares more than 16 `permissions.public_paths` is now refused at ingest
with `422 package.public_paths_too_many` (params `count`, `max`), and the refusal is logged. Before,
the manifest loader quietly kept the first 16. A manifest that reaches the catalog some other way
still keeps the first 16, and the loader now logs the entries it drops (PLG-46, #2796). The manifest
summary now always carries the effective `ctx.http` budget as
`permissions_summary.network_rate_limit_per_minute`, including the default of 60, which used to be
missing (PLG-51, #2798). In the Operator UI, the plugin sidebar now shows the budget row for every
plugin.
