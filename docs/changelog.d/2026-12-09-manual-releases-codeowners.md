### Changed — releases are cut by hand by a code owner; a merge needs a code owner's approval (2026-12-09)

`auto-release.yml` no longer runs on every push to `main`. A code owner starts it on `main`
(`gh workflow run auto-release.yml --ref main`); the run refuses anyone not listed in the new
`.github/CODEOWNERS` and any other ref (ADR-0453). Version computation, changelog, images and
SDK publishing are unchanged. A pull request into `main` needs one approval from a code owner,
enforced by the ruleset on `main` (ADR-0454); the local `.hooks/pre-push` guard is removed,
`.hooks/pre-commit` stays. `CONTRIBUTING.md` and `AGENTS.md` describe the new flow, including how
larger features land: one branch, a draft pull request from day one, `main` merged in weekly.
