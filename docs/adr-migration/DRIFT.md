# Deviations found during the migration

Where the code does something other than a record says. The area spec states what the code does
and points here; in phase 4 every entry becomes an issue and the spec points to the issue
instead. The migration never changes code.

| Id | Rule id | Source ADR | Kind (deviation / conflict) | Intended | Actual, with evidence (file:line) |
| -- | ------- | ---------- | --------------------------- | -------- | --------------------------------- |
| D-1 | DOC-19 | 0451 | deviation | Every merge needs the approval of a code owner other than the author (ADR 0451 cites ADR 0454). | No `CODEOWNERS` file; `main` branch protection has `require_code_owner_reviews: false`, `required_approving_review_count: 0`; ruleset "Protect Main" has no `pull_request` rule (`gh api repos/byte5ai/idaria/branches/main/protection`, `…/rulesets/16221541`, 2026-12-10). ADR 0454 does not exist on `main`. |
