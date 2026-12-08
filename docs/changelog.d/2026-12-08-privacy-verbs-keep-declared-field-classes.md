### Fixed — privacy verbs keep declared field classes (2026-12-08)

Datasets the Privacy Shield's verbs derive (`v4_filter`, `v4_sort`, `v4_top_n`, `v4_select`,
`v4_distinct`, `v4_group`, `v4_aggregate`, `v4_join`, `v4_union`) now keep the field classes a
tool declared for its result (`piiFields`, spec 2042 §5.10), also under a name `v4_union` gives a
column. Built-in privacy guard 0.16.6. No migration, no new environment variable.
