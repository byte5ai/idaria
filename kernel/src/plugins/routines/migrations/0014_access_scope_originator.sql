-- ADR 0424 — access scopes in routine runs. Additive and idempotent
-- (ADD COLUMN IF NOT EXISTS): applying it twice changes nothing, and rows
-- written before it read as "no originator" / "not scoped".
--
-- ADR 0424 §9 — the originator of a routine: the person in whose turn it was
-- created, from the kernel's record of that turn (an account id, a routing
-- principal, an Entra object id with the tenant the channel verified; or the
-- API key whose owner it is). A routine run is an unattended run: a scoped
-- tool runs in it only when this person holds the scope now. NULL for
-- routines created before this migration and for one created outside a turn
-- the kernel can attribute: such a routine holds no scope.
ALTER TABLE routines
  ADD COLUMN IF NOT EXISTS originator JSONB NULL;

-- Only an object (or NULL) is an originator; anything else would read as
-- "no originator" anyway, but the column should never hold it.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'routines'::regclass AND conname = 'routines_originator_object'
  ) THEN
    ALTER TABLE routines
      ADD CONSTRAINT routines_originator_object
      CHECK (originator IS NULL OR jsonb_typeof(originator) = 'object');
  END IF;
END $$;

-- ADR 0424 §10 — a run whose output carries data of an access scope. Such a
-- delivery is never read again as conversation context (ADR-0279): it would
-- reach a later turn without its label.
ALTER TABLE routine_runs
  ADD COLUMN IF NOT EXISTS access_scoped BOOLEAN NOT NULL DEFAULT false;
