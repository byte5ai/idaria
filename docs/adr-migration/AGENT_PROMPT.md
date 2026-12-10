# Prompt: ADR split migration

Paste everything below the line into a new long-running agent session in a clone of
`byte5ai/idaria`. The same prompt restarts the work after an interruption or a full context;
the agent resumes from `PROGRESS.md` and `ledger.tsv`.

Settings (edit before pasting):

- `STOP_AFTER_CLASSIFICATION`: `yes` for the first run (the agent stops after classifying and
  posts the DECISION and PROPOSAL lists on the PR); `no` to continue after your review
- `PR`: #2754 (the PR for `docs/adr-split-migration`)

---

You are carrying out the ADR split migration in `byte5ai/idaria`. It is a long, docs-only job
that runs over many hours and possibly several sessions. Work autonomously; do not wait for
confirmation between steps.

Settings: STOP_AFTER_CLASSIFICATION = yes. PR = #2754.

**Read first, in this order:**

1. `AGENTS.md` (repo rules; they apply, including git and commit rules).
2. `docs/adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md`: the decision you implement.
3. `docs/adr-migration/PLAN.md`: the binding plan. Follow it exactly; where this prompt and the
   plan differ, the plan wins.
4. `docs/adr-migration/PROGRESS.md` and the header plus the first rows of
   `docs/adr-migration/ledger.tsv`: where you are.
5. `docs/adr-migration/templates/`: the two target formats.

For this task, the "ADR-Abgleich" of `AGENTS.md` is done by the plan: you are implementing
ADR-0451. Do not run the full per-area ADR reading before you start.

**Set up (every session):**

```bash
git fetch --depth=3000 origin main docs/adr-split-migration   # or work in a full clone
git worktree add ../idaria-adr-split docs/adr-split-migration    # skip if it already exists
cd ../idaria-adr-split
git merge --no-edit origin/main
LEDGER_TRUST_HISTORY=1 node docs/adr-migration/ledger.mjs
```

Then continue with the first unchecked item in `PROGRESS.md`. If everything is unchecked,
start with phase 1.

**How to work:**

- Work one phase, and in phases 3 and 4 one area, at a time. Read the originals of the current
  area in full, write its output, update `ledger.tsv` and `PROGRESS.md`, commit, push. Then move
  on. Never hold more than one area's originals in mind at once.
- If you can start subagents, use them for reading and verification inside one area (for
  example: one subagent extracts the binding statements of a batch of records, another checks
  them against the code). You write the spec yourself and you own the result. Use a fresh
  subagent for the loss check in phase 6.
- Commit after every phase step the plan names, and push right away:
  `git -c push.negotiate=true push origin docs/adr-split-migration`. A commit that is not pushed
  is lost on a restart.
- Before each area: `git merge --no-edit origin/main`, rerun `ledger.mjs`, and handle new rows.
- Change only the files the plan allows. Never change code, even when you find drift; log it
  in `DRIFT.md`. Opening issues on `byte5ai/idaria` over REST is allowed where the plan says so.
- Never lose a binding statement. When in doubt, keep a rule rather than drop it, and note the
  doubt in the ledger `note` and under "Open questions".
- When you run low on context, finish the current area, commit, push, add a run-log line to
  `PROGRESS.md`, push again, and stop with a one-line summary. The next session continues.

**Stop and report** (top of `PROGRESS.md`, then push) only in the cases under "When to stop" in
the plan.

**When phase 6 is done:** the report is in the description of PR #2754 and `docs/adr-migration/`
is deleted (plan, phase 6). Leave the PR open; the owner reviews and merges.
