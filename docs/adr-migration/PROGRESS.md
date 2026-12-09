# ADR split migration — progress

The agent updates this file before every commit. On a restart it reads this file and
`ledger.tsv` and continues with the first unchecked item.

**Stopped:** — <!-- reason and date when the agent stops early; empty while running or done -->

## Phases

- [ ] 0 — Set up (worktree, merge main, ledger refreshed)
- [ ] 1 — Classify every ledger row
- [ ] 2 — Archive the originals
- [ ] 3 — Area specs (list below)
- [ ] 4 — Rewrite the decisions (list below)
- [ ] 5 — Redirects, links, process docs, guard test
- [ ] 6 — Verify and report

## Classification totals

<!-- After phase 1: DECISION n, MERGE n, RULE n, HISTORY n, and the DECISION list. -->

## Areas

| Area | Spec (phase 3) | Decisions (phase 4) | Words |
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
