### Changed — `main` lands through the merge queue (ADR-0381) (2026-12-08)

Merge queue enabled 2026-12-08 (owner decision, measurement week ended early): 21 finished
pull requests waited, 13 of them behind `main`, and landing them one update round at a time
would have taken three to four hours. The ruleset "Protect Main" now requires the five checks
(`middleware`, `schema`, `desktop`, both `audit` legs) without `strict` and a merge queue
(squash, groups of 1 to 3, three groups built at a time, all-green groups only, 30-minute check
timeout); `strict` is off in the classic branch protection, `enforce_admins` stays on. A green
pull request is enqueued with `gh pr merge <n> --auto` instead of being updated onto `main`;
REST `PUT …/merge` no longer applies. ADR-0381 is Accepted; AGENTS.md "Landen" follows.
