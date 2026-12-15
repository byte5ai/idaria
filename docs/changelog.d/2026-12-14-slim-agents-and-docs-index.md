### AGENTS.md and the docs index are short, with a word budget

`AGENTS.md` drops from 3,600 to about 900 words: its sections on moderators, channel-triggered workflows, tool
callers and execution scopes restated ADRs 0023 to 0032, which `REDIRECTS.md` lists as removed and whose rules live in
the area specs. `docs/README.md` becomes a short map. New rule DOC-32 caps every file directly under `docs/` at 4,000
words and `AGENTS.md` at 1,500, enforced by `adrIndexGuard.test.ts`, with `CHANGELOG.md`, `upgrading.md`,
`terminology.md` and two public guides exempt.
