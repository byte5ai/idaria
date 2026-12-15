### `docs/security-architecture.md` is now a section index

The security document (101k words) is replaced by a table that maps each old section number, such as `§10m`, to the
area-spec rules that now hold it, so the citations in code comments, tests and upgrade notes still resolve. Its
binding statements moved into the area specs in the rule-move PRs of the docs cleanup. `docsClaimsGuard.test.ts` now
reads the area specs instead of the security document; PRV-7, PRV-60, AUT-8 and TRN-46 name the identifiers it checks.
DOC-11 and DOC-23 say what the file still is.
