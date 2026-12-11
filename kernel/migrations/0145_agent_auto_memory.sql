-- ── Per-agent automatic memory switch (#2582, ADR-0428) ────────────────────
-- The automatic memory writers — fact extraction over a written turn and the
-- auto-promotion of a turn to memorable knowledge — run for every agent today.
-- They read the answer and the tool digest, so content an agent fetched with a
-- tool can end up in long-term memory; prompt rules do not reliably stop them.
-- The operator switches them per agent. TRUE keeps today's behaviour for every
-- agent; the kernel reads the column live before each extraction and skips it
-- when the value cannot be read (fail closed).
--
-- Idempotent (the CI schema job applies everything twice).

ALTER TABLE agents ADD COLUMN IF NOT EXISTS auto_memory BOOLEAN NOT NULL DEFAULT TRUE;
