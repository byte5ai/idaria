### Consultation broker split, one silence re-check for both turn loops (#2514)

No behaviour change. `middleware/src/consultation/consultationBroker.ts` was above the 800-line
limit: the team rules of ADR-0387/0431 (lead → member snapshot, whether a turn may treat a
colleague as its own team, the member's starting labels, `readThroughTeam`,
`LEAD_READS_MEMBER_ANSWER`, `TEAM_CONSULTATION_TERMS`) moved to `teamConsultation.ts`, the
broker's texts to `consultationTexts.ts`, the registry readings to `consultRegistry.ts`. The broker
re-exports what moved, so importers are unchanged. In `orchestrator.ts` the silence re-check after
a readable team contribution, duplicated in the buffered and the streamed turn loop, is one step
(`silenceRecheckStep`) both call; a test runs each case through both loops and compares.
