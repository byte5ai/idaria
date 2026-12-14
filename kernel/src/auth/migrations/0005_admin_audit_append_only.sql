-- #2851 (AUT-54) — `admin_audit` is append-only in the database, not only by
-- convention.
--
-- No kernel code updates or deletes an audit row and there is no route that
-- would, but nothing stopped a statement that did. Modelled on the receipt
-- chain's guards (core migration 0064): a row trigger refuses UPDATE and
-- DELETE, and a statement trigger refuses TRUNCATE, which row triggers do not
-- see. Like those guards this is defence in depth, not proof: the table owner
-- (usually the app role) can drop or disable the triggers. The one-time
-- instance migration of ADR-0362 (`scripts/rebrand/instance`) does that for
-- the length of its own transaction to rewrite old plugin ids.

CREATE OR REPLACE FUNCTION admin_audit_forbid_change() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'admin_audit is append-only: % is forbidden (#2851)', TG_OP;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS admin_audit_append_only ON admin_audit;
CREATE TRIGGER admin_audit_append_only
  BEFORE UPDATE OR DELETE ON admin_audit
  FOR EACH ROW EXECUTE FUNCTION admin_audit_forbid_change();

DROP TRIGGER IF EXISTS admin_audit_no_truncate ON admin_audit;
CREATE TRIGGER admin_audit_no_truncate
  BEFORE TRUNCATE ON admin_audit
  FOR EACH STATEMENT EXECUTE FUNCTION admin_audit_forbid_change();
