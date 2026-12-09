### Fixed — ADR 0428: the last automatic memory writers follow the per-agent switch (2026-12-09)

The three residuals ADR 0428 listed now honour `agents.auto_memory`, read live and fail closed:

- **Scratch reaper (#2610):** the scratch promotion batch job reads the agent's switch before a
  run and again right before each promotion, through the kernel's `ConfigStore.readAutoMemory`
  (`configStore`, resolved per read; the extras read `agents` nowhere themselves); off (or unreadable), the agent's aged `memory`-tool notes stay notes — not scored, not
  promoted, not dropped — and nothing of that agent is due.
- **Plan step summaries (#2611):** the kernel's bounded `knowledgeGraph@1` keeps a step's
  `resultSummary` result text only while the turn's agent's switch reads on; otherwise the step
  keeps the tool name (`<tool>:`) and its status. A plan write outside an agent turn keeps no
  result text either. The plan runner and plugin-api are unchanged.
- **Startup backfill (#2612):** a session transcript block now carries `<!-- tail-only -->` for a
  turn the graph held tail-only (switch off, or a scoped tool read under ADR 0424 §10), and
  `BACKFILL_AT_STARTUP=1` replays such turns tail-only, without entities. The mark sits under the block's heading, so an answer containing
  a `---` rule cannot split it off. Transcripts written before this change carry no mark: a
  backfill replays their turns as normal turns, also ones the graph held tail-only, and makes
  them recallable again — keep `BACKFILL_AT_STARTUP` off on an instance with such turns.
