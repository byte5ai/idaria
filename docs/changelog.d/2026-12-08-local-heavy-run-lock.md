### Local test and build runs are limited to two at a time

Parallel agent sessions each started a full suite and drove a 16-core machine to load 309.
In `middleware/`, `npm test`, `npm run test:pg` and `npm run build` now go through
`scripts/heavy-run.mjs`: two slots shared by all worktrees of a machine, no lock with `CI=true`
and none in the image build (the Dockerfile runs `build:unlocked`).
Locally a run tests 2 files in parallel instead of 4 (`IDARIA_TEST_CONCURRENCY`, at most 4), and
the new `npm run test:file -- <files>` runs single test files without a slot.
