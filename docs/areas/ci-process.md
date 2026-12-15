# CI and process — rules (test layers, ratchets, evals, the dependency audit, specs and worktrees, the CI pipeline, the idaria Admin pin, changelog fragments, landing pull requests, SDK checks)

<!-- Paths are relative to the repository root; `ci` is `.github/workflows/ci.yml`. Repository settings were read
over the GitHub REST API. -->

**Code:** `.github/workflows/`, `.github/scripts/`, `.github/audit-exceptions.json`, `.github/dependabot.yml`, `.hooks/`,
`script/setup`, `scripts/admin-ui-checkout.mjs`, `kernel/scripts/check-*.mjs`, `kernel/test/golden/`, `kernel/test/adversarial/`
**Decisions:** [ADR-0157](../adr/0157-spec-driven-workflow-and-worktree-discipline.md) specs, worktrees and squash-merged PRs, [ADR-0437](../adr/0437-main-lands-without-up-to-date-via-rest-squash-merge.md) landing
without "up to date", no merge queue, [ADR-0454](../adr/0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md) one long-lived branch, a code owner's approval, [ADR-0479](../adr/0479-the-kernel-source-lives-in-the-folder-kernel-deployment-names-stay.md) check names outlive the folder name

## Test layers

<a id="cip-1"></a>**CIP-1** — CI runs these layers: the unit and route tests (`npm run test` in `kernel`, `node:test` via
`tsx`, no database, `--test-concurrency=4`); the Postgres tests (`npm run test:pg`, serial, on a real pgvector service container); the schema job, which applies
every migration to pgvector and then applies them again as an idempotency check, skipping on the second pass the files
whose columns a later migration renamed (`-- renames-column:`); the workspace packages, the updater sidecar
(`npm run test:updater`) and the Python PII-detector sidecar as named steps; and an image build of the kernel
`Dockerfile` without pushing (`build.yml`; the UI image is built from the pin, [CIP-10](#cip-10)).
A check that asserts nothing fails: the Postgres check fails on `skipped > 0` or `ran < PG_TEST_FLOOR`;
`IDARIA_EXPECT_LOOPBACK=1` (also set by `CI`) turns a loopback skip into a failure; the prompt-PII eval fails on an empty
evaluation and holds per-locale floors; a package with a test script and no test files is left out of the step rather
than run with `--passWithNoTests`; `npm run test:filetimes` fails when a test file uses more than half of the file-scoped
`--test-timeout`. Generated artifacts are drift-checked (`plugin-ui:css:check`, `manifest:i18n:check`, the compose
overlay render, "overlay images are pullable").
*Source: ADR 0149; ADR 0364; ADR 0369; ADR 0375.*

<a id="cip-16"></a>**CIP-16** — Test switches the kernel never reads, listed in `kernel/.env.example`:
`IDARIA_EXPECT_LOOPBACK=1` (CIP-1); `IDARIA_CLI_LIVE_PROBE=1` runs `cliGateLiveProbe.test.ts` against the real `claude`
CLI with the production argv and a prompt to run `whoami`, and fails on any non-idaria tool call (spends subscription
quota, needs a signed-in CLI); with it, `IDARIA_CLI_NEGATIVE_CONTROL=1` adds the control run with the old argv, which
passes on the first non-idaria tool call in up to a few attempts (it does not check that the command ran) and can run a
shell command on that machine. CI sets neither CLI switch; without them those tests skip.
*Source: #991, #1017 (no ADR).*

<a id="cip-2"></a>**CIP-2** — A test that needs Postgres is named `*.pg.test.ts`; a suite with both legs is split into
`foo.test.ts` (database-free), `foo.pg.test.ts` and shared code in a non-test module. `npm run test:pg` is the only CI
step with a test DSN, so a Postgres suite self-skips under `npm run test`. `npm run test:pg:names`
(`scripts/check-pg-test-names.mjs`) fails when a test file reaches `test/_helpers/pgTestDb.ts`, directly or through a
helper, without the `.pg.test.ts` name; the two suites gated on `DATABASE_URL` alone stay outside CI and outside the
guard. `PG_TEST_FLOOR` in `ci.yml` is the `ran=` count a fresh database prints: a PR adding Postgres tests raises it, a PR
folding tests lowers it and says why, and `skipped` must be 0; the aggregate `middleware` job checks it over the shard
counts, and a shard with `ran == 0` or `skipped != 0` fails. A failed setup fails: a suite gates on `probePgTest`, which
skips only without a DSN, with an unreachable database or without pgvector, and never turns a failed migration into a
skip. Accepted by the maintainers: parallel PRs touching Postgres tests conflict on the floor line; a reused local
database can fail where a fresh CI database passes, and CI is the reference.
*Source: ADR 0035; ADR 0375.*

<a id="cip-3"></a>**CIP-3** — Debt is held by ratchets that commit a number and only move toward more checking; raising a
baseline is a hand edit visible in the diff: `kernel/test-typecheck-baseline.json` (`npm run typecheck:test` fails on
any error beyond the baseline; `--update` only lowers it), `PG_TEST_FLOOR`, and the per-locale floors of the prompt-PII
eval. A ratchet that reached its goal is removed (the core-decoupling ratchet was deleted on 2026-08-21). Accepted by the
maintainers: ratchet files conflict between parallel branches.
*Source: ADR 0149; ADR 0035.*

## Evals

<a id="cip-4"></a>**CIP-4** — Model behaviour is gated by evals outside the unit suite. The golden set
(`kernel/test/golden`) runs frozen tuples (user message, answer, trace fields, fixture excerpts, fixture Odoo records,
expected status) through a real `FactCheckPipeline` with fixture sources (no Postgres, no live Odoo, no agent runtime); it
asserts the verdict class and optionally the producing path (`expected.via`) by majority over re-runs, pins the
fact check's model (`FACT_CHECK_MODEL`, overridable by `GOLDEN_MODEL`), and fails an entry that lands in `unavailable`. The
adversarial suite has two tiers: Tier A runs the real defence against a hostile fixture, reads the verdict off the
produced artifact and runs in `npm test` on every PR; Tier B escalates over several turns, a three-juror panel scores the
transcript and `findIdentityLeaks` is a hard oracle overriding the vote, key-gated in the eval workflow only. Outcomes
are compared with `baseline.json`; a regression (`held → breached`, or a missing baseline scenario) fails. The runners
are `*.eval.ts` (`npm run eval:golden`, `npm run eval:adversarial`); without `ANTHROPIC_API_KEY` the golden eval and Tier B
skip with a notice and exit 0, and the pure harness parts have key-free unit tests. `golden-eval.yml` runs on push to
`main`, on dispatch and on Mondays 06:00 UTC, `adversarial-eval.yml` likewise on Tuesdays; neither runs on pull requests,
and a running eval is not cancelled by the next commit. A new fact-check path adds a golden corpus entry; a new injection
or wire defence adds an adversarial corpus entry and a `baseline.json` line. Accepted by the maintainers: the golden set
judges the fact check on frozen answers, so an agent regression is out of its scope; a regression is found after merge;
a repository without the key reports green without measuring anything.
*Source: ADR 0071; ADR 0149.*

## The dependency audit

<a id="cip-5"></a>**CIP-5** — A high or critical npm advisory blocks the merge. The `audit (high+critical block)` job runs
one leg per directory with its own `package.json` and lockfile (today `kernel` only), each a required check on
`main` (the `kernel` leg reports under its former name, `audit (high+critical block) (middleware)`, [DEP-16](deployment.md#dep-16)); `.github/scripts/audit-scope.test.mjs` fails when a tracked lockfile directory is missing from the matrix, and a
new package directory needs an audit leg, a Dependabot block and, once on `main`, a required check. A registry error is
not a result: three attempts (20 s, then 40 s backoff), then the leg fails; only the repository variable
`AUDIT_ALLOW_REGISTRY_OUTAGE=true` (set by an admin for a confirmed outage) downgrades that to a warning, never once the
full tree has findings. Accepted by the maintainers: an npm outage blocks all merges until an admin sets the override;
moderate and low advisories are not gated.
*Source: ADR 0151; ADR 0364.*

<a id="cip-6"></a>**CIP-6** — Exceptions live in `.github/audit-exceptions.json`, judged by `audit-gate.mjs`, and are made
only for advisories nothing fixes; when a fixed version exists the dependency moves. An entry names the GHSA id, the
package, the workspaces, the `via` dependencies, a reason of at least 40 characters, a `reviewed` date not in the future
and an `expires` date at most 90 days later (`MAX_EXCEPTION_DAYS`). A dev-tooling exception needs the advisory absent
from the production tree (`npm audit --omit=dev`) and every route to a vulnerable copy to start at a devDependency named
in `via`; a production exception (`"production": true`) is only for an advisory no release fixes within the major a
production dependency pins, with `via` naming the production dependencies every route starts at, and without one a
production finding fails. Routes come from the lockfile, resolved like Node's `node_modules`, not from the report's
`effects`. A devDependency that ships as a runtime counts like production (`RUNTIME_DEV_DEPENDENCIES`, empty since the
desktop app's `electron` left, ADR 0481). An expired
entry that still covers a finding fails the leg; one within 14 days of expiry is announced; an entry or `via` name that
matches nothing is flagged for removal (a clean tree goes through the gate too); a malformed entry fails all legs.
Dependabot runs weekly on Monday 06:00 Europe/Berlin, one npm block per audited directory, at most five open PRs each,
dev-tooling patches and minors grouped, and named majors held with reasons in `.github/dependabot.yml`. Accepted: the production exception GHSA-mrhx-c7xc-m3w5 in `zod` 3.x via `botbuilder` 4.23.3, renewed
2026-11-23 until 2027-02-21 (inbound Bot Framework requests never reach the affected array schemas).
*Source: ADR 0151.*

<a id="cip-15"></a>**CIP-15** — In a run that audits (a pin-only run skips audit and upload and fails the leg
unless the pin build succeeded), each audit leg runs `.github/scripts/audit-scope.test.mjs` and `.github/scripts/audit-gate.test.mjs` before it audits, and
always archives those of `audit-report.json`, `audit-stderr.log`, `audit-prod.json` and `audit-prod-stderr.log` that
exist (the production pair only when the full tree has findings) as the workflow artifact `npm-audit-<dir>`.
`audit-gate.mjs` judges dates in UTC: an exception whose `reviewed` date is ahead of today in UTC is malformed and fails
every leg whose gate runs; a registry outage passed by `AUDIT_ALLOW_REGISTRY_OUTAGE=true` skips the gate. A new leg's
status context becomes a required check only after the pull request that adds the leg is on `main`; a required context
that never reports blocks every open pull request.
*Source: ADR 0151.*

## Specs, worktrees and merging

<a id="cip-7"></a>**CIP-7** — Non-trivial features follow spec → plan → tasks → implement in independently testable slices,
with spec-kit scaffolding in `.specify/`; the constitution (`.specify/memory/constitution.md`) is the checklist for plans
and PRs (plugin isolation and lifecycle, contract-first extensibility through `plugin-api`, server-side business logic,
the test-green gate, privacy by capability, observability) and binds as written until its version is bumped. The main
clone never receives commits: `.hooks/pre-commit` refuses a commit from the main tree whatever the branch, and
`script/setup` activates it (`git config core.hooksPath .hooks`). The bypasses are explicit: `ALLOW_MAIN_TREE_BRANCH=1`
for one command, and `git config engineering-standards.main-tree-discipline false` per repository. There is no local push
guard: the ruleset on `main` refuses direct pushes ([CIP-14](#cip-14)). `main` is reached only
through PRs with Conventional Commit subjects, squash-merged, the PR title becoming the commit subject, without
`Co-Authored-By` trailers for AI agents. `scripts/*.workflow.mjs` never push or merge on their own; opening or merging a
PR is an explicit step of a top-level session. Accepted by the maintainers: the hook is
local and opt-in, so a clone that never ran `script/setup` is held only by the ruleset on `main`; the constitution has
drifted and still binds as written until bumped.
*Source: ADR 0157; ADR 0451; ADR 0454.*

## The kernel jobs

<a id="cip-8"></a>**CIP-8** — The kernel suite runs as parallel jobs behind one required check: `middleware-checks`
(build, lint, typecheck, the drift and gate steps, the workspace, updater and sidecar suites), `middleware-unit` (three
shards) and `middleware-pg` (two shards), each installing and building through `.github/actions/kernel-setup` and
carrying the `scope` condition of CIP-9, plus the collecting job `middleware (lint + typecheck + test)`. The job ids
and check names kept the former folder name ([DEP-16](deployment.md#dep-16)); their working directory is `kernel`. Shards go
through node (`node --test --test-shard=<i>/<n>` in `NODE_OPTIONS`; the shard count is the matrix length;
`--test-concurrency` stays 4 per shard). Each `middleware-pg` leg has its own pgvector service, runs its share of
`test:pg` serially, fails on `skipped > 0` or `ran = 0` and uploads one count artifact. The collecting job needs `scope`
and the three jobs, runs unless `scope` answered `full=false`, fails unless each ended in `success`, checks the expected
number of shard artifacts (`SHARDS`), sums them against `PG_TEST_FLOOR` ([CIP-2](#cip-2)) and requires zero
skipped. `test:filetimes` checks the files of its own shard. `.github/scripts/ci-scope.test.mjs` holds this shape. The
CI job `schema` and its `MIGRATION_DOMAINS` list are the only order across migration series
([MEM-14](memory-context.md#mem-14)). CI runs the C0 prompt-PII eval (`promptDetectorEval.ts --check`, regex set only)
on every full run and fails when a locale falls below its floor in `validation/ci-baseline.json`, a locale with fixtures
has no floor, a locale evaluates fewer than `minItemsPerLocale` items, or nothing was evaluated
([PRV-8](privacy-shield.md#prv-8)). Accepted by the owner: six runners per run instead of one; a shard runs a different
set of files side by side, so a test that depends on another file's side effects is cross-file pollution and is fixed,
not hidden by a shard count; the same holds for a Postgres suite that relied on another suite's migrations.
*Source: ADR 0375; ADR 0119; ADR 0090.*

## The idaria Admin pin

<a id="cip-9"></a>**CIP-9** — A pull request is pin-only when it is a `pull_request` event from this repository with a
non-empty file list that changes `admin-ui.json` and nothing else except changelog fragments (`docs/changelog.d/*`,
not `README.md`); editing `docs/CHANGELOG.md`, the rule or the workflow makes it a full run. Doubt is the full run: any
other event, a fork, an empty file list, a second file; pushes to `main` are never shortened. The rule is
`.github/scripts/ci-scope.mjs`, tested in the `scope` job on every run. For a pin-only pull request `middleware` (with
its three jobs) and `schema` are skipped as jobs, and `audit` runs with its steps skipped (its leg is a
required check) on `main`'s lockfiles. The gated jobs run unless `scope` answered `full=false` in so many words: a
`scope` job that fails, is cancelled late or gives no output does not turn into passed checks, and a test holds that
condition on every job that needs `scope`. Literals both sides share are pinned in tests under `kernel/`
(`kernel/test/mcpInputReplyContract.test.ts` for the MCP input reply prefix and envelope); a bump that moves one changes those files and is no
longer pin-only. Accepted by the owner: the pin build reports through the `audit` legs, not under its own name in branch
protection, and every full run's `audit` starts after the pin job.
*Source: ADR 0369; ADR 0380.*

<a id="cip-10"></a>**CIP-10** — One checkout path: `.github/actions/checkout-admin-ui` reads `admin-ui.json`, refuses a
`repository` that is not `owner/name` or a `ref` that is not a full 40-character sha, and checks the commit out into
`./web-ui` (`persist-credentials: false`); `publish-images.yml` and the pin build use it, with an
optional deploy key (empty means an anonymous checkout of the public repository). Locally
`node scripts/admin-ui-checkout.mjs` does the same, detached, with a `--ref` override, and never touches a `./web-ui`
with uncommitted changes. `admin-ui pin (build, no push)` lives in `ci.yml`, runs only on pull requests from this
repository that change `admin-ui.json`, `.github/workflows/ci.yml` or the checkout action (never in a merge group), and
fails when the pinned commit has no root `Dockerfile`; both `audit` legs need it and fail when it ended other than
`success`, except that in a full run it may be `skipped`. No required check of a pin bump is green before the pinned UI
has built. The `web-ui` job, its `audit` leg, its Dependabot blocks and `web-ui (build, no push)` are gone from this
repository. Pull-request image checks (`middleware (build, no push)`, `admin-ui pin (build, no push)`) read the build
cache of `main`'s amd64 leg and write none; the kernel check builds with `INSTALL_SUBSCRIPTION_CLIS=false`, the image
that is released ([DEP-8](deployment.md#dep-8)). The pin is checked out through one action, used by `publish-images` and the
`admin-ui pin` job of `ci.yml`. Accepted by the owner: a fork pull
request never builds the pin, so a fork's pin is first built by release CI; the UI's tests and i18n checks run only in
the admin repository's CI; a pull request's repeated pushes read `main`'s cache instead of sharing their own.
*Source: ADR 0364; ADR 0369; ADR 0374.*

## Changelog fragments

<a id="cip-11"></a>**CIP-11** — Each pull request records its entry as `docs/changelog.d/<YYYY-MM-DD>-<slug>.md` (date of
writing plus a lower-case slug): one `###` heading and at least one paragraph, no `#` or `##` headings;
`docs/changelog.d/README.md` is the writer's guide. Nobody writes `docs/CHANGELOG.md` directly: a person runs
`node .github/scripts/generate-changelog.mjs fold` in a pull request labelled `changelog-fold`, which backfills missing
tags, puts each fragment verbatim at the top of the section of the first tag that contains the commit that added it (no
tag: `[Unreleased]`, newest first) and deletes it; nothing runs it automatically, and the release workflow never commits
the changelog. GitHub Releases are the changelog's source of truth. The CI job `changelog fragment` (pull requests only)
fails a malformed fragment and an edit of `docs/CHANGELOG.md` by a pull request that neither deletes a fragment nor
carries `changelog-fold`, and warns when code (anything outside `docs/` that is not Markdown) changes without a fragment;
the label `no-changelog` silences the warning. It is not a required check, so a missing fragment never blocks a merge.
The 721 old `[Unreleased]` sections of 2026-07-06 to 2026-12-03 are only in git history (the journal file was
removed on 2026-12-14). Accepted by the owner: recent history spans two places (fragments and the changelog; AGENTS.md
names the reading order); labels are read when a run starts, so a label set after the push needs a re-run.
*Source: ADR 0380; ADR 0158.*

## Landing pull requests

<a id="cip-12"></a>**CIP-12** — `main` lands without "up to date": the required checks are not strict
(`strict_required_status_checks_policy: false` in the ruleset "Main", the only protection on `main`; there is no
classic branch protection), and the ruleset has no `merge_queue` rule; adding a queue again is a new decision. What stays: the three required checks
(`middleware (lint + typecheck + test)`, `schema (migrations on pgvector)`,
`audit (high+critical block) (middleware)`; the two desktop checks left with the app, ADR 0481) and the pull request rule
([CIP-14](#cip-14)); a ruleset binds admins too, only its bypass actor is exempt. Squash merges take the pull request title as subject (`squash_merge_commit_title: PR_TITLE`), so
the title's Conventional Commit type decides the next release's version ([DEP-6](deployment.md#dep-6)). One coordinating session lands,
serially, over REST: `gh api -X PUT repos/byte5ai/idaria/pulls/<n>/merge -f merge_method=squash -f sha=<head>`, only with
the required checks green on the current head, never when `mergeable_state` is `dirty` or `blocked`, never with
`update-branch` (a conflicting pull request goes back to its author, one merely behind lands as it is), about 30 s apart.
After each batch it checks the `push` runs on `main`; when `main` turns red, landing stops and a fix goes first. Fork pull
requests land only after review. The `merge_group` trigger, the `scope` answer for merge groups (always full) and the
pin job's merge-group guard stay in `ci.yml` and do nothing while no queue exists. The way back to strict is the ruleset flag `strict_required_status_checks_policy`. Accepted by the owner: two pull requests that are each green can break `main` together; the guards are procedure of the coordinating session, not
enforced by GitHub. The ruleset's bypass actor (the owner) stays for emergencies ([CIP-14](#cip-14)); a bypass merge is noted
in a changelog fragment.
*Source: ADR 0437; ADR 0158; ADR 0381.*

<a id="cip-14"></a>**CIP-14** — `main` is the only long-lived branch. Every change starts on a topic branch from `main`
(`feat/…`, `fix/…`, …) and ends in a squash-merged pull request into it; external contributors fork. A larger feature is
built on one branch and lands in one pull request: the draft opens on the first day, `main` is merged into it at least
weekly (merged, not rebased, when more than one person pushes to it), and it passes the same gates as any other pull
request. A pull request into `main` needs one approval from a code owner listed in `.github/CODEOWNERS`; a push after
an approval dismisses it, the most recent push must be approved by someone other than its pusher, and every review
thread must be resolved. The ruleset "Main" holds this as its `pull_request` rule (one approving review,
`require_code_owner_review`, `dismiss_stale_reviews_on_push`, `require_last_push_approval`,
`required_review_thread_resolution`, squash as the only allowed merge method); merge commits and rebase merges are also
off in the repository settings, and a merged branch is deleted. The ruleset refuses deletion, direct pushes, force pushes
and merges without the approval and the required checks, for admins too. Its one bypass actor, the owner, has
`pull_request` mode: he can merge a pull request past the rules but cannot push to `main` directly; a bypass merge is
noted in a changelog fragment. Accepted: anyone with admin rights can change the ruleset; a larger feature still
ends in one large pull request, and a direct push is refused by the server, not locally.
*Source: ADR 0454.*

## SDK checks

<a id="cip-13"></a>**CIP-13** — `middleware-checks` packs the four SDK packages and fails when npm already has the same
version with different content: every file byte for byte except `README.md` and `CHANGELOG.md`, and `package.json` in
every field a consumer resolves through (not `private`, `description`, `keywords`, `scripts`, `devDependencies`,
`publishConfig`, `files`, `repository`, `homepage`, `bugs`, `author`, `contributors`, `funding`); a toolchain change that
alters emitted files therefore needs a version raise. Once publishing is on (`NPM_PUBLISH_ENABLED == 'true'`), a pull
request that changes a package's `src/` or a consumer field of its `package.json` against its base (`HEAD^1`) without
raising the version fails. The release job applies the same comparison again ([DEP-15](deployment.md#dep-15)); a
published version is immutable in content ([PLG-35](plugin-platform-services.md#plg-35)). The core-decoupling script and its CI
job were deleted at zero; bringing the Dev Platform back into the kernel is an ordinary decision made in review, not a
ratchet. Accepted by the owner: the content check needs the public npm registry and fails, rather than passes, when it
cannot reach it.
*Source: ADR 0405; ADR 0063.*
