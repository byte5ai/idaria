# Contributing to idaria

Thanks for considering a contribution. Issues, pull requests, and design
discussions are all welcome — please follow the conventions below so your
change can land quickly.

## Before you start

- For non-trivial changes, please open an issue first to discuss the
  approach. We'd rather catch a "this conflicts with the post-1.0 plugin
  marketplace" disagreement at issue-time than at PR-review-time.
- Read the [Code of Conduct](CODE_OF_CONDUCT.md) — Contributor Covenant 2.1
  applies to all interactions.
- Security issues do **not** belong in the public issue tracker. See
  [SECURITY.md](SECURITY.md) for the private channel.

## Contribution priority

Not every contribution gets the same review turnaround. Roughly highest to
lowest:

1. **Bug fixes**, especially regressions against a released version
2. **Security improvements** (coordinate sensitive ones privately first, see
   [SECURITY.md](SECURITY.md))
3. **Performance improvements** that ship with a before/after benchmark
4. **New features** that match the roadmap in the
   [README](README.md#status-and-roadmap)
5. **Documentation and examples**

This is a guide, not a gate. A well-scoped docs fix still lands faster than a
sprawling feature nobody asked for.

## Local development setup

Prerequisites:

- Node.js **26.x** (`.nvmrc` names the major — `nvm use` picks the newest
  26 you have installed). `engines` with `engine-strict` refuses any other
  major on `npm install`, but nothing checks the version when you build or
  test: run `nvm use` in the repository before `npm run build` and
  `npm test` too. The native modules (`better-sqlite3`, `argon2`, `sharp`) are
  N-API and no longer tie the install to a Node ABI.
- Docker + Docker Compose (for the local Postgres + optional service
  sidecars).
- An Anthropic API key for end-to-end testing of agent flows.

Bootstrap:

```bash
git clone https://github.com/byte5ai/idaria.git
cd idaria
cp kernel/.env.example kernel/.env   # set ANTHROPIC_API_KEY
docker compose up -d postgres

# Kernel (Express + plugin runtime + builder)
cd kernel
nvm use
npm install
npm run dev                                  # starts on :3979

# Admin UI (optional): it lives in byte5ai/idaria-admin. This checks out
# the commit this core commit pins (admin-ui.json) into ./web-ui (gitignored).
cd ..
node scripts/admin-ui-checkout.mjs
cd web-ui && npm ci && npm run dev           # see that repository's README
```

Changes to the admin UI are made and reviewed in
[`byte5ai/idaria-admin`](https://github.com/byte5ai/idaria-admin). This
repository ships the UI commit pinned in `admin-ui.json`; bumping that pin is
an ordinary pull request here (ADR 0364).

The kernel re-builds and re-types every workspace package on `npm run
dev`; the first cold start takes ~30 seconds, subsequent restarts are
incremental.

## Branches

There is one long-lived branch: `main`. It only ever holds reviewed code
and is always releasable. Everything else is a topic branch (`feat/…`,
`fix/…`) that starts at `main` and ends in a pull request back into it
(ADR 0454).

`main` is guarded on the server by the branch ruleset, not by local git
hooks: no direct pushes, no force pushes, no merge without an approved
pull request and green required checks. The only exception is an emergency
bypass by the owner, recorded in a changelog fragment.

## Verification before pushing

```bash
# In kernel/
npm run typecheck    # TypeScript --noEmit, runs across all workspaces
npm run lint         # ESLint flat-config + autofix; CI runs the same set
npm test             # Node test runner against the workspace test suite
```

CI runs the same verification on every pull request. Please ensure all
checks are green locally before opening a PR — it shortens the review cycle
for everyone.

## Pull request workflow

1. **Branch from `main`.** External contributors fork `byte5ai/idaria`;
   maintainers may push topic branches to this repository directly.
2. **Commit messages** follow [Conventional
   Commits](https://www.conventionalcommits.org/):
   - `feat(scope): subject` for new functionality
   - `fix(scope): subject` for bug fixes
   - `refactor(scope): subject` for non-behavioural code changes
   - `docs(scope): subject`, `chore(scope): subject`, `ci(scope): subject`
   - `test(scope): subject`, `perf(scope): subject`
   - Body explains the **why**, not the **what**. The diff already
     explains the what.
   - **No `Co-Authored-By:` trailers for AI agents** (Claude, Codex,
     Copilot, etc.). Commits are made under the contributor's configured
     git identity, with no model-attribution footer.
3. **Pull request**: describe the change, link the issue if applicable,
   include manual-test notes for anything that touches a UI or a runtime
   path. Mark draft PRs early to invite feedback before the change is
   "done".
4. **Review**: a merge needs one approval from a code owner
   ([`.github/CODEOWNERS`](.github/CODEOWNERS)). Pushing after an approval
   dismisses it, and the latest push must be approved by someone other than
   the person who pushed it. We aim to respond within 5 business days; if
   you don't hear back, ping the PR.
5. **Required checks**: `middleware`, `schema` and the `audit` job
   (middleware). The memory-access suites run as part of `npm test`; the
   weekly `memory-acl-mutation` run checks that those suites actually catch
   broken access rules.
6. **Merge**: once a PR is approved and its required checks are green,
   a maintainer squash-merges it. The PR title becomes the commit subject
   (with `(#n)`), the PR's commit messages become the body. A PR does not
   have to be up to date with `main`, and there is no merge queue
   (ADR 0437, which supersedes ADR 0381): PRs land one after the other,
   and a PR with a merge conflict goes back to its author. If `main`
   turns red after a merge, landing stops until a fix PR is in.

### Larger features

A larger feature is built on one branch and lands in one pull request.
Three rules keep that from turning into a surprise at the end:

- **Open a draft PR on day one.** CI runs on every push, and code owners
  can follow the work instead of meeting it all at once. Ask for feedback
  on milestones along the way; the final approval only has to cover what
  changed since.
- **Keep the branch current.** Merge `main` into it at least once a week,
  more often when `main` moves fast. If more than one person pushes to the
  branch, merge rather than rebase, so nobody's history is rewritten. The
  squash merge at the end flattens it either way.
- **Same gates as every other PR.** One code owner approval and all
  required checks. Size is no reason to review less.

## Releases & changelog

- **Releases are cut by hand, by a code owner** (ADR 0453). Merging into
  `main` does not release anything. A code owner runs the `auto-release`
  workflow on `main` (`gh workflow run auto-release.yml --ref main`, or
  "Run workflow" in the Actions tab). It derives the next version from the
  Conventional Commit messages since the last tag and creates the tag and
  the GitHub Release. The workflow refuses to run for anyone not listed in
  `.github/CODEOWNERS` and on any branch other than `main`. There is no
  release PR to approve: everything in the release was already approved on
  its way into `main`.
- A release is published as soon as its container images are pushed
  (ADR 0372). The workflow then moves GitHub's "Latest" flag to the highest
  published version, best effort: if that fails, the flag stays on an older
  release and the run shows a warning with the repair command
  ([DEP-6](docs/areas/deployment.md#dep-6)). idaria ships no desktop installers (ADR 0481).
- Each GitHub Release gets a categorized changelog (Added/Changed/Fixed,
  generated from commit subjects by `.github/scripts/generate-changelog.mjs`)
  as part of the same step that creates the tag. This is the canonical,
  always-current changelog per version.
- **Changelog entries are fragments** (ADR 0380). Every pull request adds
  its entry as a file of its own, `docs/changelog.d/<YYYY-MM-DD>-<slug>.md`:
  a `###` heading and a paragraph on what changed and why (guide:
  `docs/changelog.d/README.md`). Do **not** write under `## [Unreleased]` in
  `docs/CHANGELOG.md` — two pull requests doing that always conflict, two new
  files never do. The `changelog fragment` CI job fails a direct edit and
  warns when code changes without a fragment; set the label `no-changelog`
  when there is nothing to record.
- `docs/CHANGELOG.md` is a periodically-refreshed *mirror* of the release
  data, not auto-committed on every release (`main`'s ruleset
  requires a PR, and this org doesn't allow GitHub Actions to open pull
  requests — a bot-PR-per-release isn't actually less manual work than not
  having one). Refresh it in a pull request labelled `changelog-fold` with
  `node .github/scripts/generate-changelog.mjs fold` (after
  `git fetch --tags`): it backfills a section for every missing tag and moves
  each fragment into the section of the release that shipped it. **Do not
  hand-edit past version sections** — they're regenerated the same way.
- Because the generator only recognizes `feat`/`fix`/`perf`/`refactor`/`revert`
  (chore/docs/test/ci/style/build are treated as internal and omitted),
  accurate Conventional Commit types are what keeps the changelog honest —
  see the commit-message rules above.

## Code conventions

- **TypeScript strict mode** is non-negotiable. Use `unknown` over `any`,
  prefer discriminated unions over flag-based shapes, type all public
  exports explicitly.
- **ESLint flat config** lives at the repo root. Auto-fixable issues
  should be auto-fixed (`npm run lint`); fail-build issues should be
  resolved before pushing rather than disabled per-line.
- **Testing**: every new public function or API surface needs at least
  one test. Use the Node test runner (`node:test`) for kernel; Vitest
  is **not** a dependency in kernel.
- **Comments** explain non-obvious *intent* — what's surprising about this
  code, what trade-off was made, what alternative was considered and ruled
  out. Auto-generated boilerplate (param descriptions that just restate
  the type) is noise; please skip it.
- **Terminology**: [`docs/terminology.md`](docs/terminology.md) is binding
  for code, docs, specs, UI texts, API descriptions, issues, pull requests
  and plugin manifests in this repo and every `idaria-*` sister repo. Use
  its terms with exactly its meanings (agent, blueprint, capability plugin,
  blueprint plugin, skill, channel, management layer, …); retired terms such
  as "orchestrator" as a product concept are not used.

## Security guidelines

The kernel runs plugin code and custodies administrator secrets, so a few rules
are non-negotiable in any contribution:

- Never interpolate untrusted input into a shell command. Use argument arrays
  or `execFile`, never string concatenation into `exec`.
- Unwrap symlinks before any path operation on an administrator-supplied path, so a
  crafted link cannot escape the directory it is meant to stay in.
- No `eval` or `new Function()` on untrusted content in plugin code.
- Validate cron strings before they reach the scheduler.

The patterns behind these rules live in
[`docs/security-architecture.md`](docs/security-architecture.md). Read it
before you touch the vault, the plugin loader, or any ingress channel.

### Dependency hardening

- **npm**: pin to a caret range (`^x.y.z`). Patch-level auto-updates are
  acceptable; open ranges (`*`, `latest`) and unpinned minors are not.
- **GitHub Actions**: pin third-party actions to a full commit SHA, not a
  moving tag. First-party `actions/*` may stay on a major tag.

## Plugin contributions

Channel and integration plugins generally belong in their own repositories
under maintainer ownership rather than the core `idaria` repo, to keep the
surface area focused. If you have an idea for a new plugin, please open a
discussion first — we'll point you at the plugin scaffolding and document
the integration points.
