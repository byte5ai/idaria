-- ADR 0424 §9 — the originator of a routine: the person in whose turn it was
-- created, from the kernel's record of that turn (an account id, a routing
-- principal, an Entra object id with the tenant the channel verified; or the
-- API key whose owner it is). A routine run is an unattended run: a scoped
-- tool runs in it only when this person holds the scope now. NULL for
-- routines created before this migration and for one created outside a turn
-- the kernel can attribute: such a routine holds no scope.
ALTER TABLE routines
  ADD COLUMN IF NOT EXISTS originator JSONB NULL;
