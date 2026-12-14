### Changed — agent egress of a workflow step is enforced by default (2026-12-14)

**Behaviour change.** `CONDUCTOR_AGENT_EGRESS_MODE` now defaults to `enforce` (#2889). An agent step whose run carries
labels the step agent's grants do not cover (or a classification label, or an unreadable set) no longer runs: it fails
`discretion_refused` and takes its fallback; a step without a fallback ends the run as `failed`, and so does the third
refusal of the same step when its fallback leads back to it. Until now the default was `audit`, which recorded the would-be refusal with
the marker `mode:audit_only` in `discretion_flow_audit` and ran the step anyway; that phase was meant to last one
release and has run since v0.312.0. Before updating, check the `mode:audit_only` rows of your instance; set
`CONDUCTOR_AGENT_EGRESS_MODE=audit` to keep the old behaviour while you fix grants. An environment copied from the
earlier `kernel/.env.example` carries an explicit `CONDUCTOR_AGENT_EGRESS_MODE=audit` line: remove it, or the new
default does not apply. A failed read of an agent's MCP tool grants now withholds only its MCP servers; its enabled plugins and base modules
still count as granted, where before the whole grant set came back empty. The agent egress also writes an audit
row for an allowed flow that crosses a context now, like the people and integration egresses (#2890, CON-32). CON-30 now
states that a plugin or MCP action result must carry its `access_scope` label before scoped tools open in workflow
steps; a guard test fails if `scopedToolsInWorkflows` is wired without it (#2888).
