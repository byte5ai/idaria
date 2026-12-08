### ADR 0438 proposed: a conductor run carries a discretion label set

Docs only. ADR 0438 (status `Proposed`) recommends one label set per conductor run, in the
shape of ADR 0019: agent steps, plugin and MCP actions, channel events and agent-started runs
add labels, each agent step's turn starts with the run's set, and `say` posts, human steps,
write actions, `webhook.post`, outbound webhooks with context and steps of other agents are
checked against it. A follow-up run (ADR 0435) inherits the set when `pass` carries a value, and
`pass` may then name an agent step's result. It names the need for a conductor migration and
lists eight open decisions for the owner. No code changes.
