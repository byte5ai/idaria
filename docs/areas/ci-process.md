# CI and process — rules (test layers, ratchets, evals, the dependency audit, specs, worktrees and merging)

<!-- Part 1 of the ci-process spec; the parts are ci-process.md and ci-process-pipeline.md (the CI pipeline, the admin-UI
pin, changelog fragments, landing PRs, SDK checks). Paths are relative to the repository root; `ci` is
`.github/workflows/ci.yml`. -->

**Code:** `.github/workflows/`, `.github/scripts/`, `.github/audit-exceptions.json`, `.github/dependabot.yml`, `.hooks/`,
`script/setup`, `middleware/scripts/check-*.mjs`, `middleware/test/golden/`, `middleware/test/adversarial/`
**Decisions:** [ADR-0157](../adr/0157.md) specs, worktrees and squash-merged PRs

## Test layers

<a id="cip-1"></a>**CIP-1** — CI runs these layers: the unit and route tests (`npm run test` in `middleware`, `node:test` via
`tsx`, no database, `--test-concurrency=4`); the desktop tests (`node --test` against a stubbed `electron` on Node 24);
the Postgres tests (`npm run test:pg`, serial, on a real pgvector service container); the schema job, which applies
every migration to pgvector and then applies them again as an idempotency check, skipping on the second pass the files
whose columns a later migration renamed (`-- renames-column:`); the workspace packages, the updater sidecar
(`npm run test:updater`) and the Python PII-detector sidecar as named steps; and an image build of the middleware
`Dockerfile` without pushing (`build.yml`; the UI image is built from the pin, [CIP-10](ci-process-pipeline.md#cip-10)).
A check that asserts nothing fails: the Postgres check fails on `skipped > 0` or `ran < PG_TEST_FLOOR`;
`IDARIA_EXPECT_LOOPBACK=1` (also set by `CI`) turns a loopback skip into a failure; the prompt-PII eval fails on an empty
evaluation and holds per-locale floors; a package with a test script and no test files is left out of the step rather
than run with `--passWithNoTests`; `desktop-apps.yml` takes `require_release`, so a missing release fails instead of
attaching nothing; `npm run test:filetimes` fails when a test file uses more than half of the file-scoped
`--test-timeout`. Generated artifacts are drift-checked (`plugin-ui:css:check`, `manifest:i18n:check`, the compose
overlay render, "overlay images are pullable"). Known deviation: see DRIFT.md D-178. Accepted by the maintainers: the
kernel suite runs on Node 22 only, although the desktop app runs the kernel on Electron's Node.
*Source: ADR 0149; ADR 0364; ADR 0369; ADR 0375.*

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
baseline is a hand edit visible in the diff: `middleware/test-typecheck-baseline.json` (`npm run typecheck:test` fails on
any error beyond the baseline; `--update` only lowers it), `PG_TEST_FLOOR`, and the per-locale floors of the prompt-PII
eval. A ratchet that reached its goal is removed (the core-decoupling ratchet was deleted on 2026-08-21). Accepted by the
maintainers: ratchet files conflict between parallel branches.
*Source: ADR 0149; ADR 0035.*

## Evals

<a id="cip-4"></a>**CIP-4** — Model behaviour is gated by evals outside the unit suite. The golden set
(`middleware/test/golden`) runs frozen tuples (user message, answer, trace fields, fixture evidence, fixture Odoo records,
expected status) through a real `VerifierPipeline` with fixture sources (no Postgres, no live Odoo, no orchestrator); it
asserts the verdict class and optionally the producing path (`expected.via`) by majority over re-runs, pins the
verifier's model (`VERIFIER_MODEL`, overridable by `GOLDEN_MODEL`), and fails an entry that lands in `unavailable`. The
adversarial suite has two tiers: Tier A runs the real defence against a hostile fixture, reads the verdict off the
produced artifact and runs in `npm test` on every PR; Tier B escalates over several turns, a three-juror panel scores the
transcript and `findIdentityLeaks` is a hard oracle overriding the vote, key-gated in the eval workflow only. Outcomes
are compared with `baseline.json`; a regression (`held → breached`, or a missing baseline scenario) fails. The runners
are `*.eval.ts` (`npm run eval:golden`, `npm run eval:adversarial`); without `ANTHROPIC_API_KEY` the golden eval and Tier B
skip with a notice and exit 0, and the pure harness parts have key-free unit tests. `golden-eval.yml` runs on push to
`main`, on dispatch and on Mondays 06:00 UTC, `adversarial-eval.yml` likewise on Tuesdays; neither runs on pull requests,
and a running eval is not cancelled by the next commit. A new verifier path adds a golden corpus entry; a new injection
or wire defence adds an adversarial corpus entry and a `baseline.json` line. Accepted by the maintainers: the golden set
judges the verifier on frozen answers, so an agent regression is out of its scope; a regression is found after merge;
a repository without the key reports green without measuring anything.
*Source: ADR 0071; ADR 0149.*

## The dependency audit

<a id="cip-5"></a>**CIP-5** — A high or critical npm advisory blocks the merge. The `audit (high+critical block)` job runs
one leg per directory with its own `package.json` and lockfile (`middleware`, `desktop`), each a required check on
`main`; `.github/scripts/audit-scope.test.mjs` fails when a tracked lockfile directory is missing from the matrix, and a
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
`effects`. `electron` counts as a runtime (`RUNTIME_DEV_DEPENDENCIES`), and Dependabot never ignores its majors. An expired
entry that still covers a finding fails the leg; one within 14 days of expiry is announced; an entry or `via` name that
matches nothing is flagged for removal (a clean tree goes through the gate too); a malformed entry fails all legs.
Dependabot runs weekly on Monday 06:00 Europe/Berlin, one npm block per audited directory, at most five open PRs each,
dev-tooling patches and minors grouped, and named majors held with reasons in `.github/dependabot.yml`. Known deviation:
see DRIFT.md D-179. Accepted: the production exception GHSA-mrhx-c7xc-m3w5 in `zod` 3.x via `botbuilder` 4.23.3, renewed
2026-11-23 until 2027-02-21 (inbound Bot Framework requests never reach the affected array schemas).
*Source: ADR 0151.*

## Specs, worktrees and merging

<a id="cip-7"></a>**CIP-7** — Non-trivial features follow spec → plan → tasks → implement in independently testable slices,
with spec-kit scaffolding in `.specify/`; the constitution (`.specify/memory/constitution.md`) is the checklist for plans
and PRs (plugin isolation and lifecycle, contract-first extensibility through `plugin-api`, server-side business logic,
the test-green gate, privacy by capability, observability) and binds as written until its version is bumped. The main
clone never receives commits: `.hooks/pre-commit` refuses a commit from the main tree whatever the branch, and
`.hooks/pre-push` refuses a direct push to `main` or `master`; `script/setup` activates both
(`git config core.hooksPath .hooks`). The bypasses are explicit: `ALLOW_MAIN_TREE_BRANCH=1` and `ALLOW_PUSH_TO_MAIN=1`
for one command, and `git config engineering-standards.main-tree-discipline false` per repository. `main` is reached only
through PRs with Conventional Commit subjects, squash-merged, the PR title becoming the commit subject, without
`Co-Authored-By` trailers for AI agents. `scripts/*.workflow.mjs` never push or merge on their own; opening or merging a
PR is an explicit step of a top-level session. Known deviation: see DRIFT.md D-180. Accepted by the maintainers: hooks are
local and opt-in, so a clone that never ran `script/setup` is held only by branch protection; the constitution has
drifted and still binds as written until bumped.
*Source: ADR 0157; ADR 0451.*
