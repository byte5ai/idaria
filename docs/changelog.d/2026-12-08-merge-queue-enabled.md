### Changed — `main` lands without "up to date" and without the merge queue (2026-12-08)

Owner decision 2026-12-08. The merge queue of ADR-0381 was switched on in the morning and off
again in the afternoon: enqueuing works only through GraphQL, and with many parallel sessions
every enqueue failed on GitHub's secondary GraphQL limit (no pull request entered the queue in
two hours, while 21 finished pull requests waited, 13 of them behind `main`). The ruleset
"Protect Main" now requires the five checks (`middleware`, `schema`, `desktop`, both `audit`
legs) without `strict`, and `strict` is off in the classic branch protection as well;
`enforce_admins` and the pull request requirement stay. A green, reviewed pull request is
squash-merged over REST (`PUT …/pulls/<n>/merge` with `sha`) without updating it onto `main`.
Accepted risk: two individually green pull requests can break `main` together (ADR-0381,
option B); a red `push` run on `main` is fixed first. ADR-0381 stays `Proposed`; a record for
this decision follows. AGENTS.md "Landen" follows.
