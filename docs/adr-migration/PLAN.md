# ADR split migration — plan

This folder drives the one-time migration that [ADR-0451](../adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md)
decides: docs state what holds, ADRs record decisions in force, one living spec per area holds
the rules. A long-running agent does the work on the branch `docs/adr-split-migration` (PR #2754),
started with [`AGENT_PROMPT.md`](AGENT_PROMPT.md). **This folder is deleted in the last phase**:
it is a plan, and plans do not belong in `docs/` (ADR-0451). The pull request keeps its history.

| File | Purpose |
| ---- | ------- |
| `PLAN.md` | This plan. Binding for the agent. |
| `AGENT_PROMPT.md` | The prompt that starts and restarts the agent. |
| `PROGRESS.md` | Phase and area checklist, open questions, run log. The resume point. |
| `ledger.tsv` | One row per ADR: measured columns plus the agent's classification. The state. |
| `ledger.mjs` | Builds and refreshes `ledger.tsv`; keeps the working columns. |
| `DRIFT.md` | Deviations between code and records found during the run; they become issues. |
| `templates/` | The new ADR form and the area spec form. |

## Starting point (2026-12-09)

366 records, about 380,000 words. 102 were added in `fix:` pull requests, 34 of 59 supersessions
came within a day, the median record names 16 code identifiers, 11 records on `main` say
`Proposed` (10 of them are in force). ADR numbers are cited about 6,300 times outside `docs/adr/`
and about 6,100 times between records. Hence the core constraint: **every number keeps resolving.**

## Target layout

```
docs/adr/
  README.md        ADRs in force: index (number, title, date, areas), how to write one, the bar
  0000-template.md the new form (templates/adr.md); no status
  NNNN-<slug>.md   decisions in force only; number and file name unchanged
  REDIRECTS.md     every number that left: where its content is now, or that it no longer holds,
                   with a permalink to its last text in git history
docs/areas/
  README.md        the areas, what a spec is, rule ids, how rules change
  <area>.md        one per area, at most 4,000 words, describing what the code does
```

There is **no archive folder**. Originals stay reachable through permalinks
`https://github.com/byte5ai/idaria/blob/<sha>/docs/adr/<file>`, where `<sha>` is the `main`
commit recorded as `ORIGINALS_SHA` in `PROGRESS.md` (records that arrive later: the `main` commit
the agent merged when it picked them up; note it in the ledger `note`).

### Areas

One spec per topic-map area of today's `docs/adr/README.md`. Rule ids use the prefix.

| Slug | Prefix | Topic-map area |
| ---- | ------ | -------------- |
| `product-docs` | DOC | Product, licence, documentation |
| `agent-model` | AGT | Agent model: virtual employees, envelope, consultation, discretion, triggers |
| `facilitators` | FAC | Facilitators |
| `plugin-platform` | PLG | Plugin platform |
| `builder` | BLD | Builder, sandbox, published apps, self-extension, skills, dev platform, plugin UI |
| `turn-pipeline` | TRN | Turn pipeline: tool loop, stream events, verifier, fast lane, plans, tasks, evals |
| `models` | MOD | Models: providers, adapters, model gateway, logins, usage, embeddings, transcription |
| `privacy` | PRV | Privacy Shield, receipts, AI disclosure |
| `auth` | AUT | Authentication, sessions, secrets, API conventions, outbound rules, audit |
| `memory` | MEM | Memory, knowledge graph, persistence, migrations, object storage |
| `conductor` | CON | Conductor: workflows, runs, human steps, events, webhooks, discussions |
| `channels` | CHN | Channels and the send contract |
| `mcp` | MCP | MCP: client and public endpoint |
| `builtin-tools` | TLS | Built-in tool plugins: diagrams, office, web search |
| `web-ui` | WUI | Web UI (operator UI) |
| `desktop` | DSK | Desktop app |
| `deployment` | DEP | Deployment, self-update, versioning, releases |
| `ci-process` | CIP | CI, tests, dependencies, engineering process |

A spec over 4,000 words is split into `<area>-<part>.md` (same prefix, ids unique across parts).

**High-stakes areas:** `privacy`, `auth`, `plugin-platform`, `agent-model`. They get a full loss
check in phase 6, and every deviation found there is listed first in the report.

## Classification

Every ledger row gets one `class`, a `target`, and a `note` (the reason, at most 15 words).

| Class | Meaning | `target` |
| ----- | ------- | -------- |
| `DECISION` | A decision in force; the file stays and is rewritten to the new form. | empty in phase 1; its rule ids after phase 2 |
| `MERGE` | The same decision as another record; folds into it and its file goes. | the surviving number (lowest of the group) |
| `RULE` | In force, but no decision of its own: it becomes area spec rules and its file goes. | area slug, then the rule ids after phase 2 |
| `DROPPED` | No longer holds (fully replaced, or the code no longer does it). File goes. | the number or rule that replaced it, or `none` |
| `PROPOSAL` | Was never put in force. File goes; the content becomes an issue. | the issue number after phase 4 |

**The bar for `DECISION`** (ADR-0451): real alternatives with a lasting trade-off, **and** at
least one of: cross-cutting, externally visible contract, hard to reverse, security or privacy
posture, accepted residual risk. Strip the function names, paths and error codes: if what is left
is still worth arguing about a year from now, it is a decision. The commit prefix does not decide:
a `fix:` that chose between real alternatives can be a decision.

**Records marked `Proposed`:** check whether the code does it (the merged commit that cites the
record is the usual evidence). In force → classify like any other record. Not in force →
`PROPOSAL`. Partly in force → the part in force is classified normally, the rest goes into the
issue; note both in `note`.

**Records marked `Superseded` or `Superseded in part`:** the chain becomes one record. The
surviving number is the lowest one that still holds a decision in force; the later records
`MERGE` into it; the approaches they ended become "Considered Options" with the reason they lost.
A record whose whole content no longer holds is `DROPPED`.

Signals, not verdicts: a high `code_refs`, a title that states a behaviour ("a new web chat id
must be lower case"), a single area and few citations point to `RULE`. Foundational records
(0001–0022), records cited from many areas and records naming an accepted residual risk point
to `DECISION`.

**Expected result: 40 to 80 `DECISION` rows.** More than 100 means the bar was not applied.

## Phases

One commit per step named below, one commit per area in phases 2 and 3. Push after every commit.
`done` in the ledger becomes `yes` when a row's content has its final home (phase 2 for `RULE`,
phase 3 for `DECISION` and `MERGE`, phase 4 for `DROPPED` and `PROPOSAL`).

### Phase 0 — Set up

1. Worktree on `docs/adr-split-migration` with enough history (`git fetch --depth=3000 origin`
   or a full clone). Merge `origin/main` into the branch.
2. Record the merged `origin/main` commit as `ORIGINALS_SHA` in `PROGRESS.md`.
3. `LEDGER_TRUST_HISTORY=1 node docs/adr-migration/ledger.mjs`.
4. Read ADR-0451, this plan, `PROGRESS.md`, both templates.

### Phase 1 — Classify

Read every record far enough to classify it: title, status line, context, decision, consequences;
for `Proposed` records also the code. Fill `class`, `target` (for `MERGE`/`DROPPED`), `note`.
Commit every 50 rows. At the end, write the class totals, the full `DECISION` list and the
`PROPOSAL` list into `PROGRESS.md`.

If `STOP_AFTER_CLASSIFICATION` is `yes` (the default), stop here: push, set "Stopped" in
`PROGRESS.md` to "classification ready for review", and post the totals plus both lists as a
comment on the pull request. The owner reviews and restarts the agent with
`STOP_AFTER_CLASSIFICATION = no`; corrections arrive as ledger edits or as a comment to read.

### Phase 2 — Area specs (one area at a time)

The record files are still in place; read them there. For each area in the order of the table:

1. Merge `origin/main`, rerun `ledger.mjs`, classify any new rows (records added after
   `ORIGINALS_SHA`: note the `main` commit in `note`).
2. Collect every row whose `areas` contains the slug, of any class except `PROPOSAL`. Read them
   in full.
3. Extract every **binding statement**: a rule, contract, default, limit, invariant, error
   behaviour, or accepted residual risk. Context and options stay out of the spec.
4. **Place each rule once,** in the area that owns the code it binds; others link to it.
   Duplicates from several records become one rule with several sources.
5. **Check every rule against the code** (`rg` for the identifiers, routes, statuses, defaults).
   The spec states what the code does. Where the code deviates from the record, write the rule as
   the code behaves, add `Known deviation: see DRIFT.md D-<n>` (replaced by the issue link in
   phase 4), and log the intended rule, the actual behaviour and the evidence in `DRIFT.md`.
   **Never change code.**
6. Records that contradict each other: the later one wins when it replaced the earlier; otherwise
   the code decides, and the other reading goes into `DRIFT.md` as a conflict.
7. Write `docs/areas/<area>.md` from `templates/area-spec.md`. Rule ids `<PREFIX>-<n>`, in order
   of appearance, never reused. Every rule ends with its source: `Source: ADR 0447 rule 5`
   (code comments cite "ADR 0447 rule 5", so the old rule number matters).
8. A rule may be shorter than the original, never weaker. Limits, defaults, refusal codes and
   residual risks keep their full meaning.
   **In `privacy` and `auth` only:** every rule gets a line `Tested by: <test file> › <test name>`
   for each existing test that checks it (search the tests for the identifiers, routes and codes
   the rule names), or `Tested by: none`. This is the backlog of #2768; do not write tests.
9. Put the rule ids into `target` for every `RULE` row and add them to `DECISION`/`MERGE` rows.
10. Check the budget, commit `docs(areas): <area> spec from ADRs (ADR 0451)`.

### Phase 3 — Rewrite the decisions

For each `DECISION` row, area by area (merge `origin/main` first):

1. Rewrite `docs/adr/NNNN-<slug>.md` in place from `templates/adr.md`, using the record and every
   record that `MERGE`s into it.
2. Keep: the problem, the options really considered (including approaches that later records
   ended, with why they lost), the chosen option and why, every accepted residual risk. Drop: file
   paths, internal names, error-code lists, test names; they are in the spec now. No status field.
3. Do not invent options, drivers or consequences. If the records hold no real alternative, it
   was not a decision: reclassify as `RULE` and make sure its rules are in the spec.
4. The date stays the original decision date. "Changes" stays empty: the migration is not a change
   of the decision.
5. At most 700 words (`text.split(/\s+/).filter(Boolean).length`). Commit per area:
   `docs(adr): rewrite <area> decisions to the short form (ADR 0451)`.

### Phase 4 — Remove, redirect, open issues

1. Delete the files of every `MERGE`, `RULE`, `DROPPED` and `PROPOSAL` row (`git rm`).
2. `docs/adr/REDIRECTS.md`: one row per removed number: `| number | original title | now |`, where
   *now* is a link to the surviving ADR, rule id links, or "no longer holds: <reason>", plus the
   permalink to the original at its commit.
3. **Issues** over REST (`gh api -X POST repos/byte5ai/idaria/issues`), one per item, no labels:
   - every `PROPOSAL` row: title `Proposal (former ADR NNNN): <title>`, body: what the record
     proposed, what of it is in force (if anything), the permalink. Put the issue number in `target`
     and in `REDIRECTS.md`.
   - every `DRIFT.md` entry: title `Code deviates from <rule id>: <short>`, body: intended rule,
     actual behaviour, evidence, source records. Replace `see DRIFT.md D-<n>` in the specs with
     the issue link. Deviations in the high-stakes areas say so in the first line of the body.
   - one comment on #2768 listing every `PRV-` and `AUT-` rule with `Tested by: none`.
4. Fix markdown links that point at removed files (about 36 outside `docs/adr/`, plus links inside
   ADRs and specs). Plain-text citations like "ADR 0447 rule 5" in code, tests, migrations and the
   changelog stay; `REDIRECTS.md` and the `Source:` tags resolve them.
5. Commit `docs: remove migrated ADR files, add redirects (ADR 0451)`.

### Phase 5 — Process docs and guard

1. `docs/adr/README.md`: rewrite for the ADRs in force (index with an areas column and no status
   column, how to write and change an ADR, the bar, links to `docs/areas/` and `REDIRECTS.md`).
   The topic map moves to `docs/areas/README.md`.
2. `docs/adr/0000-template.md` ← `templates/adr.md`.
3. `.github/PULL_REQUEST_TEMPLATE.md`, "ADR check": the area spec rules checked and one of:
   conforms; changes rules `<ids>`; adds ADR NNNN; changes ADR NNNN; removes ADR NNNN.
4. `AGENTS.md` (German; merge `main` first, other pull requests edit it too): rewrite
   "ADR-Abgleich" to ADR-0451 (read the area spec and its ADRs; rules change in the spec in the same
   PR; an ADR changes in place with a "Changes" line; no `Proposed` or `Superseded`; loosening a
   security, privacy or auth rule changes its ADR). In "Was wo dokumentiert wird": the row for
   architecture decisions, and "Offener Punkt / Backlog / TODO" now goes to a GitHub issue, not to
   the handoff roadmap. Step 5 of the "Einstiegsreihenfolge" points to `docs/areas/README.md`.
   Paragraphs that restate ADR content ("Agentenmodell", "Facilitator-Entscheidungen", …): only fix
   references that would break; moving them is #2770.
5. `CLAUDE.md`, `docs/README.md` and any doc that points at the topic map: point to
   `docs/areas/README.md`.
6. Rewrite `middleware/test/adrIndexGuard.test.ts` to check:
   - every ADR file is in the index and every index row has a file; no `## Status` section;
   - ADRs: at most 700 words, no `*.ts`, `*.tsx`, `*.mjs`, `*.sql` paths;
   - every ADR is linked from at least one area spec;
   - every number in `REDIRECTS.md` has no file, every removed number has exactly one row, and every
     redirect target (ADR file, rule id, issue link) is well-formed and, for files and rule ids, exists;
   - no number twice; area specs at most 4,000 words; rule ids unique and matching their prefix.
   Run it: `cd middleware && npm install && npm run test:file -- test/adrIndexGuard.test.ts`.
7. Update the changelog fragment `docs/changelog.d/2026-12-09-adr-split-migration.md` to state
   what changed. Commit per logical step.

### Phase 6 — Verify, report, clean up

1. Rerun `ledger.mjs`: every row has a class, a target and `done` = `yes`.
2. Guard test green; a relative-link check over `docs/adr/`, `docs/areas/`, `AGENTS.md`, `CLAUDE.md`,
   `docs/README.md` finds no broken link.
3. **Loss check by a fresh subagent** that has not seen the work (if subagents are available):
   - high-stakes areas: **every** record. For each binding statement in the original, find the spec
     rule or ADR that carries it, or the issue it went to.
   - other areas: 15 records at random (at least 5 `RULE`); every miss is fixed, then 15 more are
     drawn until a sample comes back clean.
4. Put the report into the pull request description over REST
   (`gh api -X PATCH repos/byte5ai/idaria/pulls/2754 -F body=@…`): class totals, ADRs in force with
   their areas, words per spec, words before and after, issues opened (deviations in high-stakes
   areas first), privacy and auth rules without a test, open questions. `AGENTS.md` paragraphs and
   handoff-doc content that restate rules are tracked in #2770 and #2769; add to those issues any
   paragraph or section the migration found that they do not list.
5. `git rm -r docs/adr-migration` and commit `docs: drop the migration plan (ADR 0451)`. Push.
   Leave the pull request open for review.

## Rules for the agent

- **Docs only.** Allowed: `docs/`, `AGENTS.md`, `CLAUDE.md`, `.github/PULL_REQUEST_TEMPLATE.md`,
  `middleware/test/adrIndexGuard.test.ts`, and issues on `byte5ai/idaria`. No code change, even
  for a deviation.
- **Nothing is lost.** Every binding statement of every record ends up in a spec rule, an ADR or
  an issue, or is `DROPPED` with what replaced it.
- **State lives in files.** `ledger.tsv` and `PROGRESS.md` are updated before each commit, so a
  restart continues exactly where the last commit left off.
- **Keep up with `main`.** Merge `origin/main` before each phase and each area, rerun `ledger.mjs`,
  process new records. Never rebase, never force-push.
- **Git:** branch `docs/adr-split-migration` only; conventional `docs:` subjects under 70
  characters with a body that says why; no `Co-Authored-By` trailers; never `--no-verify`; never
  merge, never change the draft state. GitHub over REST, not GraphQL.
- **When unsure,** pick the reading that loses the least, note it in the ledger `note` and under
  "Open questions" in `PROGRESS.md`, and continue.

## When to stop

Stop, push, and write the reason under "Stopped" in `PROGRESS.md` when:

- phase 1 is done and `STOP_AFTER_CLASSIFICATION` is `yes`;
- phase 1 yields more than 100 `DECISION` rows;
- a record's meaning cannot be determined from the record, its citations and the code;
- the guard test cannot be made green without touching code.
