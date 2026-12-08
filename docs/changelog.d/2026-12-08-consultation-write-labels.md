### Changed — a team member that can write starts with this conversation's labels (#2607, ADR-0431) (2026-12-08)

A lead that consults a member of its team handed the member every label its own turn held,
including the context labels of other conversations it had recalled. When the member then
wrote through an integration (the CRM agent of `idaria-integration-odoo`, ADR-0421), the
integration egress checked those conversations against the CRM's readership and refused the
write, so "the person asks the lead, the member writes after the person confirmed" never
worked. Now a team member that holds a plugin whose manifest declares a tool with
`side_effects: write` (base modules and switched-off grants do not count) starts without the
context labels of other conversations. Source and classification labels stay, the inbound check
still reads the lead's full label set against the room, whatever the member's run stores keeps
the dropped labels (`keptLabels`, `labelsToKeep`), and what was dropped is audited with label
ids only (`write_member_current_conversation`). Ordinary consultations under a grant and
members that only read are unchanged. `ConsultationBrokerDeps.pluginMayWrite`,
`DiscretionStore.pluginMayWrite`. No migration, no new environment variable.
