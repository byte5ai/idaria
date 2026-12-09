### Fixed — the startup backfill keeps a stored turn as stored (#2692, 2026-12-09)

The opt-in startup backfill (`BACKFILL_AT_STARTUP=1`, `graphBackfill.ts`) no longer replays a
turn the graph already holds. The session transcript lacks what the live turn recorded
(`owners`, `userId`, the `unprotected` provenance, a withheld answer, and in transcripts from
before #2612 the tail-only mark). A replay over a stored turn re-wrote `tailOnly` to `false`,
the answer text (undoing a withholding) and the capture verdict, so a stored tail-only turn came
back as recall material with entity anchors. A live turn of an agent is stored under
`<agent>::<scope>`, the transcript under the bare scope, so the replay also wrote a second,
reduced copy under the bare scope, which the default agent recalls. The backfill now reads the
stored turns of every conversation once (`listSessions`, `getSession`, ids only) and skips a
transcript turn when any scope of the same conversation, bare or agent-qualified, holds a turn
at the same time; the log line counts them as `existing=N`. Residual: with
`IDARIA_INJECTIVE_SCOPE_KEYS=1` a lossy scope's graph key differs from its directory name, so
such a turn is not recognised as stored.

A turn missing from the graph is still restored, now stored `unprotected` (ADR 0097: unknown
provenance counts as unprotected): the transcript holds restored real values (#1534) and does
not say whether a shield guarded the turn, so a recall under a shield leaves it out.
