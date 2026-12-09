### Docs — ADR 0437 records landing without the merge queue; three docs corrections (2026-12-08)

ADR-0437 records the owner decision of 2026-12-08 and supersedes ADR-0381: the merge queue is
off, the required checks on `main` are not strict, and one coordinating session lands pull
requests serially with a REST squash merge (head-SHA guard, green required checks on the
current head, never on `dirty` or `blocked`, no `update-branch`, about 30 seconds between
merges). The accepted risk, two individually green pull requests breaking `main` together, is
met by watching `main` after each batch and stopping on red. AGENTS.md ("Landen", the REST
bullet) and CONTRIBUTING.md ("Merge") name the rule. Also corrected: `docs/getting-started.md`
names `node scripts/admin-ui-checkout.mjs` before the build-from-source line, which failed on a
fresh clone without `./web-ui` (#2644); `docs/security-architecture.md` points to the
memory purge where it is today, `/system/storage#memory-purge`, instead of
`/admin/danger-zone` (#2645; ADR-0120 keeps the path of its time); `docs/local-dev.md` says
that `idaria-dev seed` always needs an LLM key and that `--skip-routine` only leaves out the
routine's LLM turn, and the seed's error message names System → LLM access (#2646).
