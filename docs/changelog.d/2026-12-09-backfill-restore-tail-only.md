### Fixed — restored backfill turns stay out of recall (#2724, 2026-12-09)

The opt-in startup backfill (`BACKFILL_AT_STARTUP=1`, `graphBackfill.ts`) now restores a turn
missing from the graph as continuity only: tail-only, without entity anchors, and `unprotected`
(ADR 0097). A session transcript does not record whose turn it was (`owners`, `userId`), whether
a Privacy Shield guarded it, or (before #2612) whether the agent's automatic memory was on, so a
restored turn has no known origin. Tail-only (the existing `TurnIngest.tailOnly` contract, ADR
0428) keeps it out of every turn search, the graph walk, `query_knowledge_graph`, promotion and
embedding. The turn stays in the record under the transcript's bare scope, which no live agent
reads as its context tail, so purge and the memory view still reach it. A turn the graph already
holds is still left as stored (#2692). The same applies to the offline rebuild
`scripts/backfill-from-memory-dir.ts`: it restores continuity, not recall material. The boot run
no longer declares the `embeddings` effect. The backfill's read of stored turns is pinned to
session scopes and turn ids by a test.
