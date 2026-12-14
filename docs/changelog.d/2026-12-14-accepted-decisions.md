### Changed — owner-accepted behaviour written into specs and ADRs (2026-12-14)

The owner accepted the code over the old record for sixteen deviations, so the rules and ADRs now
state it and their "Known deviation" links go. MCP: a manual OAuth client outlives its last server
(MCP-28, security architecture; a delete action is follow-up work), a `tools/list` scope refusal is
recorded in the key's usage log only (ADR 0143), the catalog metadata check accepts the endpoint
or its origin (ADR 0418), and the admin MCP routes answer `{ error }` until one router migration
(MCP-45). Agents and plugins: the kernel's moderator descriptor stays as the fallback after
uninstall (ADR 0015, AGT-13), blueprint plugins never get the shared pool and the "until 2.0.0"
wording is gone, with PostgreSQL 16/`CREATEROLE` as a residual (ADR 0015, PLG-24), the plugin
egress guard is a policy, not a boundary, and inbound processing is charged to the channel plugin
until routed (ADR 0017, PLG-10, PLG-12), administrator-written instructions and skills are
unlabelled (ADR 0019, AGT-73), scoped turns are stored tail-only until recall reads labels
(ADR 0424, AGT-137), and person paths reach top-level trees only (ADR 0426, PLG-114). Privacy:
the per-locale gate for `mask_user_prompt` is a release rule, and the privacy shield's help text
names the validated locales de, en and it (PRV-8). Channels and UI: answer length follows
`answer_verbosity`, default `standard` (CHN-20); the login gate's icon, font and design-kit paths
are static assets (WUI-3); the per-table person-data state lives in the purge preview (WUI-19);
the canvas draws channel, trigger and routine lines and matches consultations by agent pair
(WUI-27). Review on #3032 tightened the wording: prefixed blueprint tables do move into the plugin schema, the inbound context names the channel plugin, and automatic OAuth client cleanup is best effort. No behaviour changes.
