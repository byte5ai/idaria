# ADR split migration — progress

The agent updates this file before every commit. On a restart it reads this file and
`ledger.tsv` and continues with the first unchecked item.

**Stopped:** — <!-- reason and date when the agent stops early; empty while running or done -->

## Phases

- [x] 0 — Set up (worktree, merge main, `ORIGINALS_SHA` recorded, ledger refreshed)
- [ ] 1 — Classify every ledger row
- [ ] 2 — Area specs (list below)
- [ ] 3 — Rewrite the decisions (list below)
- [ ] 4 — Remove files, redirects, issues for proposals and deviations
- [ ] 5 — Process docs, guard test
- [ ] 6 — Verify, report in the PR, delete this folder

**ORIGINALS_SHA:** `fa18521da4f7bebb3b1f02a7aab5d46c1b1403e4` <!-- the main commit merged in phase 0; permalinks to originals use it -->

## Classification totals

<!-- After phase 1: DECISION n, MERGE n, RULE n, DROPPED n, PROPOSAL n; the DECISION and PROPOSAL lists. -->

## Areas

| Area | Spec (phase 2) | Decisions (phase 3) | Words |
| ---- | -------------- | ------------------- | ----- |
| product-docs | [ ] | [ ] | |
| agent-model | [ ] | [ ] | |
| facilitators | [ ] | [ ] | |
| plugin-platform | [ ] | [ ] | |
| builder | [ ] | [ ] | |
| turn-pipeline | [ ] | [ ] | |
| models | [ ] | [ ] | |
| privacy | [ ] | [ ] | |
| auth | [ ] | [ ] | |
| memory | [ ] | [ ] | |
| conductor | [ ] | [ ] | |
| channels | [ ] | [ ] | |
| mcp | [ ] | [ ] | |
| builtin-tools | [ ] | [ ] | |
| web-ui | [ ] | [ ] | |
| desktop | [ ] | [ ] | |
| deployment | [ ] | [ ] | |
| ci-process | [ ] | [ ] | |

## Open questions

<!-- One line each: ADR number, question, the reading the agent chose. -->

## Run log

<!-- One line per session: date, start commit, end commit, what was done. -->
