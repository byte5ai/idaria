### Fixed — `admin_audit` is append-only in the database (2026-12-14)

The administrator audit trail was append-only by convention only: no kernel code changes a
row, but nothing refused a statement that did. Auth migration **`0005_admin_audit_append_only`**
(auth series, ledger `_auth_migrations`) adds a row trigger that refuses UPDATE and DELETE and
a statement trigger that refuses TRUNCATE, modelled on the receipt-chain guards of core
migration `0064`. As there, the table owner can still disable them; this is defence in depth,
not proof. The one-time instance migration (`scripts/rebrand/instance`, ADR 0362), which
rewrites old plugin ids in `admin_audit`, disables the guard only inside its own transaction
and re-enables it before commit. The pg test that deleted its audit row on cleanup no longer
does (#2851). No configuration changes.
