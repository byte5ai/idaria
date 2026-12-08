### Fixed

- `idaria-dev seed` creates the groups `vertrieb`, `buchhaltung` and `it` (ADR 0424) that Mira, Jonas and Otto name in their availability, with fictional members and the local admin. Before, `role:<key>` matched no `conductor_roles` row and reached nobody. Script only (`scripts/dev-env/seed-roles.mjs`), idempotent (#2656).
