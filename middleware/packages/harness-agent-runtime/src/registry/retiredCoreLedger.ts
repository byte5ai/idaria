/**
 * The ledger of the core migration series (`middleware/migrations/`) is
 * `_core_migrations`. Before the agent-runtime rename it carried the former
 * word for the runtime in its name.
 *
 * The migrator creates its ledger itself and reads it before it applies
 * anything, so a migration file cannot rename it: by the time a file runs, a
 * fresh empty ledger would exist and every applied migration would be owed
 * again. The move therefore happens here, once, before the ledger is created
 * or read. It is a rename, not a second name the kernel reads: after it the
 * old table is gone.
 *
 * This is the single place in the package the old ledger name is spelled.
 */

/** The ledger's former name. Only ever used to move the table. */
export const RETIRED_CORE_LEDGER = '_multi_orchestrator_migrations';

/** The ledger of the core migration series. */
export const CORE_LEDGER = '_core_migrations';

/**
 * Idempotent: renames the old ledger when it exists and the new one does not.
 * Both existing is not a state any kernel produces (a kernel that created the
 * new ledger without moving the old one would have re-applied every file), so
 * it is refused instead of guessed at.
 */
export const ADOPT_RETIRED_CORE_LEDGER_SQL = `
DO $$
DECLARE
  here CONSTANT name := current_schema();
BEGIN
  -- Looked up in the schema the ledger is created in, not along the whole
  -- search_path: the statement that creates the ledger looks there and nowhere else.
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = '${RETIRED_CORE_LEDGER}' AND n.nspname = here AND c.relkind = 'r'
  ) THEN
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = '${CORE_LEDGER}' AND n.nspname = here AND c.relkind = 'r'
  ) THEN
    RAISE EXCEPTION 'both ${RETIRED_CORE_LEDGER} and ${CORE_LEDGER} exist: drop the one that is not the ledger of this database before the kernel boots';
  END IF;
  EXECUTE format('ALTER TABLE %I.%I RENAME TO %I', here, '${RETIRED_CORE_LEDGER}', '${CORE_LEDGER}');
  IF EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE c.relname = '${RETIRED_CORE_LEDGER}_pkey' AND n.nspname = here
  ) THEN
    EXECUTE format('ALTER INDEX %I.%I RENAME TO %I', here, '${RETIRED_CORE_LEDGER}_pkey', '${CORE_LEDGER}_pkey');
  END IF;
END
$$;
`;
