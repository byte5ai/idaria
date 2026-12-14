-- #2569 / ADR 0422 — a human step notifies its holders when it opens.
--
-- `notified_at` records when the open notice was claimed (claim-then-send, like
-- `last_reminder_at`). NULL means "still owed"; the await worker picks such rows
-- up on its next tick. A step with `notifyOnOpen: false`, and every timer await,
-- is written with `notified_at` already set, so it is never picked up.
--
-- Existing rows count as notified: awaits that were already open when this
-- migration runs keep their old behaviour (first message = first reminder)
-- instead of a wave of open notices on deploy. The backfill runs only together
-- with the column it fills, so a re-run can never mark a newer await as notified.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'conductor_awaits'
       AND column_name = 'notified_at'
  ) THEN
    ALTER TABLE conductor_awaits ADD COLUMN notified_at TIMESTAMPTZ;
    UPDATE conductor_awaits SET notified_at = created_at;
  END IF;
END $$;

-- The worker's poll: open human awaits that still owe their notice.
CREATE INDEX IF NOT EXISTS conductor_awaits_open_notice_idx
  ON conductor_awaits (created_at)
  WHERE status = 'waiting' AND notified_at IS NULL;
