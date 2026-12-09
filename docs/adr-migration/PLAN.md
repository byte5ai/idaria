# ADR split migration — plan

This folder drives the one-time migration that [ADR-0451](../adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md)
proposes: the existing records in `docs/adr/` are split into short decision records and one
living spec per area. The work is done by a long-running agent on the branch
`docs/adr-split-migration`, started with [`AGENT_PROMPT.md`](AGENT_PROMPT.md).

| File | Purpose |
| ---- | ------- |
| `PLAN.md` | This plan: target layout, classification, phases, rules. Binding for the agent. |
| `AGENT_PROMPT.md` | The prompt that starts (and restarts) the agent. |
| `PROGRESS.md` | Phase and area checklist plus a run log. The agent's resume point. |
| `ledger.tsv` | One row per ADR: measured columns plus the agent's classification. The agent's state. |
| `ledger.mjs` | Builds and refreshes `ledger.tsv`; keeps the working columns. |
| `templates/` | The new ADR template and the area spec template. |

## Starting point (2026-12-09)

366 records (0001–0448 with 82 unused numbers), about 380,000 words. 102 were added in `fix:`
pull requests, 34 of 59 supersessions came within a day, the median record names 16 code
identifiers. ADR numbers are cited about 6,300 times outside `docs/adr/` (code, tests,
changelog, migrations) and about 6,100 times between records. Hence the core constraint:
**every number keeps resolving.**

## Target layout

```
docs/adr/
  README.md              live ADRs only: index (number, title, status, date, areas), how to write one
  0000-template.md       the new template (templates/adr.md)
  NNNN-<same-slug>.md    live decisions only; number and file name unchanged
  archive/
    NNNN-<slug>.md       every original record, byte for byte, including the ones that stay live
    REDIRECTS.md         every number → live ADR, area rule ids, successor, or "no longer binds"
docs/areas/
  README.md              the areas, what an area spec is, how rules are numbered and edited
  <area>.md              one per area, at most 4,000 words
```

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

An area spec over 4,000 words is split into `<area>-<part>.md` files (same prefix, rule ids stay
unique across the parts) and listed in `docs/areas/README.md`.

## Classification

Every row of `ledger.tsv` gets exactly one class in the `class` column, a `target`, and a `note`
(the reason, at most 15 words). `done` becomes `yes` once the row's content has its final home:
for `RULE` after phase 3, for `DECISION` and `MERGE` after phase 4, for `HISTORY` after phase 5.

| Class | Meaning | `target` |
| ----- | ------- | -------- |
| `DECISION` | Stays a live ADR, rewritten to the new form. | empty in phase 1; the area rule ids it owns after phase 3 |
| `MERGE` | The same decision as another record; folds into it. | the surviving number (the lowest of the group) |
| `RULE` | Binding, but no decision of its own: it becomes area spec rules. | area slug, then the rule ids after phase 3 |
| `HISTORY` | Fully superseded or no longer binding. | the successor number, or `none` |

**The bar for `DECISION`** (from ADR-0451): there were real alternatives with a lasting trade-off,
**and** at least one of: cross-cutting, externally visible contract, hard to reverse, security
or privacy posture, accepted residual risk. Test: strip the function names, paths and error
codes. If what is left is still worth arguing about a year from now, it is a decision.

Signals, not verdicts: `origin` = `fix`, a high `code_refs`, a title that states a behaviour
("a new web chat id must be lower case"), a single area and few citations point to `RULE`.
Foundational records (0001–0022), records cited from many areas and records naming an accepted
residual risk the owner signed off point to `DECISION`. A "superseded in part" chain where the
later record only refines the earlier one is usually `MERGE` or `RULE`, not two decisions.

**Expected result: 40 to 80 `DECISION` rows.** More than 100 means the bar was not applied; the
agent stops and asks (see "When to stop").

Proposed records are classified like the rest. A `DECISION` that was `Proposed` stays `Proposed`.
ADR-0451 itself is `DECISION`, area `ci-process`, and is not rewritten.

## Phases

The agent works the phases in order and records each one in `PROGRESS.md`. One commit per phase,
and one commit per area in phases 3 and 4. Push after every commit.

### Phase 0 — Set up

1. Worktree on `docs/adr-split-migration` with full history (`git fetch --depth=3000 origin` or a
   full clone). Merge `origin/main` into the branch.
2. `node docs/adr-migration/ledger.mjs` (add `LEDGER_TRUST_HISTORY=1` in a deep shallow clone).
3. Read ADR-0451, this plan, `PROGRESS.md`, both templates.

### Phase 1 — Classify

Read every record far enough to classify it: title, Status, Context, Decision Outcome,
Consequences. Fill `class`, `target` (for `MERGE`/`HISTORY`), `note`. Work in number order and
commit every 50 rows (`docs: classify ADRs NNNN-MMMM for the split`), so a restart loses little.
At the end, add the class totals and the full `DECISION` list to `PROGRESS.md`.

If `STOP_AFTER_CLASSIFICATION` is `yes` in the prompt, stop here.

### Phase 2 — Archive the originals

1. Create `docs/adr/archive/`.
2. `DECISION` rows: **copy** the file into the archive (the live file is rewritten in place in
   phase 4, so `git log --follow` stays continuous).
3. `MERGE`, `RULE`, `HISTORY` rows: `git mv` the file into the archive.
4. Check that every archived file is byte-identical to its version on `origin/main`
   (`git diff --quiet origin/main:docs/adr/<f> -- docs/adr/archive/<f>` or compare `git hash-object`).
5. Commit `docs: archive original ADRs (ADR 0451)`.

Archive files are never edited after this phase.

### Phase 3 — Write the area specs (one area at a time)

For each area in the order of the table above:

1. Merge `origin/main`, rerun `ledger.mjs`, classify any new rows.
2. Collect every row whose `areas` contains the slug, of any class. Read the originals from the
   archive in full.
3. Extract every **binding statement**: a rule, contract, default, limit, invariant, error
   behaviour, or accepted residual risk. Context, options and reasoning stay out of the spec.
4. **Place each rule once.** A rule that binds several areas goes to the area that owns the code
   it binds; the others link to it. Duplicate rules from several records become one rule with
   several sources.
5. **Verify against the code.** For every rule that names an identifier, path, route, status or
   default, find it in the code (`rg`). A rule the code contradicts, or whose identifiers no
   longer exist, still goes into the spec, marked `⚠ drift`, and gets a line in
   [`DRIFT.md`](DRIFT.md) with the evidence. **Never change code.**
6. Two records that contradict each other: the later one wins when it supersedes the earlier;
   otherwise keep both, mark them `⚠ conflict`, and log it in `DRIFT.md`.
7. Write `docs/areas/<area>.md` from `templates/area-spec.md`. Rule ids are `<PREFIX>-<n>`,
   numbered in order of appearance, never reused. Every rule ends with its source:
   `Source: ADR 0447 rule 5` (the old rule number matters: code comments cite "ADR 0447 rule 5").
8. Keep conditions intact. A rule may be shorter than the original, never weaker. Limits,
   defaults, refusal codes and residual risks keep their full meaning.
9. Fill `target` in the ledger with the rule ids for every `RULE` row; add the rule ids a
   `DECISION`/`MERGE` row produced to its `target`.
10. Check the budget (4,000 words; split per the rule above) and commit
    `docs(areas): <area> spec from ADRs (ADR 0451)`.

### Phase 4 — Rewrite the decisions

For each `DECISION` row (merge `origin/main` first, as in phase 3):

1. Rewrite `docs/adr/NNNN-<slug>.md` in place from `templates/adr.md`, using the archived
   original and the originals of every `MERGE` row that targets it.
2. Keep: the problem, the options that were really considered (including rejected ones), the
   chosen option and why, and every accepted residual risk. Drop: file paths, internal function
   and class names, error-code lists, test names. Those are in the area spec now.
3. Do not invent options, drivers or consequences that the originals do not contain. If the
   originals hold no real alternative, the row was not a decision: reclassify it as `RULE`,
   delete the live file (the archive already holds the original) and make sure its rules are
   in the spec.
4. Status line: the original status, then `Rewritten under ADR-0451 on <date>; original text:
   [archive](archive/NNNN-<slug>.md)`. Supersession links between live ADRs stay; links to
   archived records point into the archive. The original date stays.
5. `## Rules` lists the area rule ids this decision owns, as links.
6. At most 700 words (counted as `text.split(/\s+/).filter(Boolean).length`). Commit per area:
   `docs(adr): rewrite <area> decisions to the short form (ADR 0451)`.

### Phase 5 — Redirects, links, process, guard

1. `docs/adr/archive/REDIRECTS.md`: one row per number that exists anywhere (live or archived):
   `| number | original title | now |`, where *now* is a live ADR link, rule id links, a
   successor link, or `no longer binds (reason)`.
2. Markdown links that point at a moved file: fix them everywhere (about 36 outside `docs/adr/`,
   plus links inside live ADRs and specs). Plain-text citations like "ADR 0447 rule 5" in code,
   tests, migrations and changelog stay as they are; `REDIRECTS.md` and the spec `Source:` tags
   resolve them.
3. `docs/adr/README.md`: rewrite for the live set (index with areas column, how to write an ADR,
   the ADR bar, links to `docs/areas/` and the archive). The topic map moves to
   `docs/areas/README.md`.
4. `docs/adr/0000-template.md` ← `templates/adr.md`.
5. `.github/PULL_REQUEST_TEMPLATE.md`, section "ADR check": name the area spec rules checked and
   one of: conforms; changes rules `<ids>` in `docs/areas/<area>.md`; adds ADR NNNN; supersedes
   ADR NNNN with MMMM.
6. `AGENTS.md` (German): rewrite "ADR-Abgleich" to ADR-0451 (read the area spec and its live
   ADRs; rules change in the spec in the same PR; new ADR only above the bar; no ADR from a
   `fix:` PR). Update the row "Architektur-Entscheidung" in the Entscheidungs-Baum and step 5 of
   the Einstiegsreihenfolge. In the paragraphs that restate ADR content ("Agentenmodell",
   "Facilitator-Entscheidungen", "Kanal-getriggerte Workflows", …) only fix references that
   would break; list them in `REPORT.md` as candidates to move into area specs.
7. `CLAUDE.md`, `docs/README.md` and any other doc that sends readers to the topic map: point
   them to `docs/areas/README.md`.
8. Rewrite `middleware/test/adrIndexGuard.test.ts` to check:
   - every live ADR is in the index, and every index row has a file;
   - live ADRs: at most 700 words, no `*.ts`, `*.tsx`, `*.mjs`, `*.sql` paths;
   - every live ADR is linked from at least one area spec;
   - every number in `archive/` and in the live set has exactly one row in `REDIRECTS.md`, and
     every redirect target (file or rule id) exists;
   - no number appears twice across live and archive;
   - area specs: at most 4,000 words each, rule ids unique and matching their prefix.
   Run it: `cd middleware && npm install && npm run test:file -- test/adrIndexGuard.test.ts`.
9. Update the changelog fragment `docs/changelog.d/2026-12-09-adr-split-migration.md` to describe
   the finished migration. Commit per logical step.

### Phase 6 — Verify and report

1. Rerun `ledger.mjs`: every row has a class, a target and `done` = `yes`.
2. Guard test green; relative-link check over `docs/adr/`, `docs/areas/`, `AGENTS.md`,
   `CLAUDE.md`, `docs/README.md` finds no broken link.
3. **Loss check, independent:** pick 15 archived records at random, at least 5 of class `RULE`.
   For each binding statement in the original, find the spec rule or live ADR that carries it.
   Use a fresh subagent that has not seen the migration work if one is available. Every miss is
   fixed, then 15 more are drawn, until a sample comes back clean.
4. Write `docs/adr-migration/REPORT.md`: class totals, the live ADR list with areas, words per
   area spec, total words before and after, the drift and conflict list, AGENTS.md paragraphs
   that should move into specs, open questions.
5. Update the PR description (REST: `gh api -X PATCH repos/byte5ai/idaria/pulls/<n> -f body=…`).
   The PR stays a draft; ADR-0451 stays `Proposed`. The owner accepts both.

## Rules for the agent

- **Docs only.** Allowed: `docs/`, `AGENTS.md`, `CLAUDE.md`, `.github/PULL_REQUEST_TEMPLATE.md`,
  `middleware/test/adrIndexGuard.test.ts`. Nothing else, no code change, even for drift.
- **Nothing is lost.** Every binding statement of every original ends up in a spec rule or a live
  ADR, or is marked in `REDIRECTS.md` as no longer binding, with the record that ended it.
- **Archive is read-only** after phase 2.
- **State lives in files.** `ledger.tsv` and `PROGRESS.md` are updated before each commit, so a
  restart picks up exactly where the last commit left off.
- **Keep up with `main`.** Merge `origin/main` before each phase and each area, rerun
  `ledger.mjs`, and process new records in the same run. Never rebase, never force-push.
  On a conflict in `docs/adr/README.md`, keep this branch's structure and take the new numbers
  from `main` into the ledger.
- **Git:** branch `docs/adr-split-migration` only; conventional `docs:` subjects under 70
  characters with a body that says why; no `Co-Authored-By` trailers; never `--no-verify`;
  never merge, never mark the PR ready. GitHub over REST, not GraphQL (`AGENTS.md`).
- **When unsure,** pick the reading that loses the least, note it in the ledger `note` and under
  "Open questions" in `PROGRESS.md`, and continue.

## When to stop

Stop, push, and write the reason at the top of `PROGRESS.md` when:

- phase 1 yields more than 100 `DECISION` rows;
- a record's meaning cannot be determined from the record, its citations and the code;
- the guard test cannot be made green without touching code;
- `STOP_AFTER_CLASSIFICATION` is `yes` and phase 1 is done.
