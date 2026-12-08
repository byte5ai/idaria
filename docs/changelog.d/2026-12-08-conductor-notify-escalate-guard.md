### Fixed — notify-and-escalate no longer escalates an acknowledged incident (#2562) (2026-12-08)

The bundled Conductor template `notify-and-escalate` guarded its acknowledgement edge on
`stepResult.acknowledged`, but every answer path of a human step (Teams card, operator inbox,
run trace) sends `{ approved }`. The guard never matched, so every acknowledged incident took
the deadline fallback at once and asked the escalation role anyway. The edge `t-acknowledged`
now checks `stepResult.approved` equals `true`, like `expense-approval`. A missed deadline still
escalates, and so does an answer without `approved` (only the raw REST route can send one). A
declined acknowledgement (`approved: false`) still ends the run as
`approval_rejected_no_transition` (ADR 0130), as before. The template is now version 2, so a
workflow instantiated from the old version shows the template-update hint; its own copy of the
graph changes only when the operator applies the update or edits the guard. A catalog test now
checks that every guard on an edge out of a human step in a bundled template reads only
`stepResult.approved`. Tests: `middleware/test/conductorNotifyAndEscalateTemplate.test.ts`,
`middleware/test/conductorTemplateCatalog.test.ts`. No migration, no new environment variable.
