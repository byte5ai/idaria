### Fixed — the startup backfill keeps a stored turn as stored (#2692, 2026-12-09)

The opt-in startup backfill (`BACKFILL_AT_STARTUP=1`, `graphBackfill.ts`) no longer replays a
turn the graph already holds. The session transcript lacks fields the live turn has (`owners`,
`userId`, the `unprotected` provenance, a withheld answer, and in transcripts from before #2612
the tail-only mark), so a replay could only write a reduced record over it: a stored tail-only
turn came back as recall material with entity anchors. The backfill reads the stored turn ids
of each conversation once (`getSession`) and skips those; a turn missing from the graph is
restored as before. The log line counts the skipped ones as `existing=N`.
