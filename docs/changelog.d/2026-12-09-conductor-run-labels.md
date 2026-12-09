### A conductor run carries a discretion label set (ADR 0438)

A workflow run now holds one discretion label set, and each step's contribution is stored
(conductor migration 0021: `discretion_labels` on `conductor_runs` and `conductor_run_steps`,
`run_id`/`step_id` on `discretion_flow_audit`, `conductor_label_reader_purges` for the user purge). Runs started before the migration keep the
previous rules. Labels come from the triggering conversation, the starting agent's turn, what an
agent step's turn read and what an action step read; a `say`, an action step's write, a webhook
subscription's context and a human step's message are checked against them, and a refusal is the
new run error `discretion_refused`. The check before an agent step starts in audit mode
(`CONDUCTOR_AGENT_EGRESS_MODE=audit`, switch to `enforce` later). A `workflow` trigger's `pass`
may now read an agent step's result; the follow-up run inherits the source's labels when a value
resolved. The user purge removes the user from stored run labels.
