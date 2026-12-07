### Fixed — two turns written in the same millisecond stay two records (2026-12-07)

A turn's id is its conversation and its time to the millisecond, and the knowledge graph
upserts by that id. Two turns of one agent in one conversation that were written in the same
millisecond therefore shared one record, and the later turn's text stood where the earlier
one's had been. `SessionLogger` now times a turn one millisecond past its last stamp when the
clock has not moved on, so every turn keeps its own record, in the transcript and in the
graph alike. A `time` a caller passes itself (recording ingest) is taken as given, and a
clock that was set back by more than a second is followed instead of holding the old time.

This was the cause of the intermittent failure of
`test/consultation/leadSeesTeamContributionE2e.test.ts` (#2512): its two rounds run within a
few milliseconds, and when both fell into the same one, the second round's answer appeared on
the first round's turn. The people egress check ran and refused in every run. The test now
has a case that holds the clock still, and `test/sessionLoggerTurnStamp.test.ts` covers the
logger. No migration, no new setting.
