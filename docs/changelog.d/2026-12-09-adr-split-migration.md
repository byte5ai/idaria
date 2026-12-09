### Proposed — ADRs record decisions, area specs hold the rules (2026-12-09)

ADR 0451 (Proposed) splits `docs/adr/` into two layers: short, immutable records for real
architecture decisions, and one living spec per area (`docs/areas/<area>.md`) for the rules,
contracts and defaults that change with the code. Since 2026-11-25 every rule had become an ADR:
366 records, 102 of them from `fix:` pull requests, most edited after acceptance and many
superseded within a day, too large to read before a task. `docs/adr-migration/` holds the plan,
the agent prompt and a ledger of all records for the one-time migration; every ADR number stays
valid through an archive of the originals and a redirect table. Nothing changes for contributors
until the owner accepts ADR 0451 and the migration lands.
