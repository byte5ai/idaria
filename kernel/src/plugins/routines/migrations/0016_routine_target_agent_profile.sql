-- The routine target's profile key (hard cut, docs/upgrading.md).
--
-- A channel plugin stores the delivery handle of a routine as JSON. When it
-- is a `RoutineTarget` (@idaria/plugin-api) it carries which profile a
-- cold-start run binds to, under a key that said "orchestrator". The key is
-- `agentProfile` now; the values (`bare`, `inherit`) stay.
--
-- The handle's column is found by type, not by name: every jsonb column of
-- `routines` that holds an object with the old key is rewritten, so this file
-- does not depend on what the column is called when it runs.
--
-- Idempotent: only objects that still carry the old key are touched. An
-- object that somehow carries both keeps the new one.

DO $$
DECLARE
  col TEXT;
BEGIN
  FOR col IN
    SELECT column_name
      FROM information_schema.columns
     WHERE table_schema = current_schema()
       AND table_name = 'routines'
       AND data_type = 'jsonb'
  LOOP
    EXECUTE format(
      'UPDATE routines
          SET %1$I = CASE
                WHEN %1$I ? ''agentProfile'' THEN %1$I - ''orchestratorProfile''
                ELSE (%1$I - ''orchestratorProfile'') || jsonb_build_object(''agentProfile'', %1$I->''orchestratorProfile'')
              END
        WHERE jsonb_typeof(%1$I) = ''object'' AND %1$I ? ''orchestratorProfile''',
      col
    );
  END LOOP;
END
$$;

-- rollback: the same statement with the two key names swapped.
