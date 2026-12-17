-- ── Generated files whose delete is still pending ────────────────────────────
-- A release (chat deleted, person purged, everything purged) whose producer was
-- not active, or whose bucket refused the delete, kept the rows unchanged: they
-- looked like the rows of a live chat, and for a deleted chat no later release
-- ever came to retry them. `released_at` marks such rows. A marked row no longer
-- keeps its key alive; the kernel retries it when its producer registers a
-- deleter again and on a timer, and drops it once the object is gone. Writing
-- the same row again (the same chat produces the same file) clears the mark.
ALTER TABLE generated_objects ADD COLUMN IF NOT EXISTS released_at timestamptz;

CREATE INDEX IF NOT EXISTS generated_objects_released_idx
  ON generated_objects (producer) WHERE released_at IS NOT NULL;
