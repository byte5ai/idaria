### Fixed — notify-and-escalate no longer escalates an acknowledged incident (#2562) (2026-12-08)

The bundled Conductor template `notify-and-escalate` guarded its acknowledgement edge on
`stepResult.acknowledged`, but the card of a human step answers `{ approved: true }`. The
guard never matched, so every acknowledged incident took the deadline fallback and asked the
escalation role anyway. The edge `t-acknowledged` now checks `stepResult.approved`, like
`expense-approval`. A missed deadline still escalates; a declined acknowledgement (`approved:
false`) still ends the run as `approval_rejected_no_transition` (ADR 0130), as before. The fix
reaches workflows instantiated from the template from now on; a workflow created from it earlier
keeps its own copy of the graph and needs the guard changed in the editor. Test:
`middleware/test/conductorNotifyAndEscalateTemplate.test.ts`. No migration, no new environment
variable.
