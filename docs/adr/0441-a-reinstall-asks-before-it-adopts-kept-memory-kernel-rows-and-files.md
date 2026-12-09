# 0441 — A reinstall asks before it adopts kept memory, kernel rows and files

## Status

Proposed

- **Date:** 2026-12-09
- **Deciders:** Owner (byte5), decision on issue #2650 (variant A: the install job asks)
- **Supersedes:** in part
  [ADR-0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md)
  D4: the sentence "Memory and object-store files do not count either", and the fact that the
  SQL grant is the only place that asks. Everything else in ADR-0425 stays.

## Context and Problem Statement

ADR-0425 keeps a plugin's data when the plugin is uninstalled. A reinstall under the same id
gets that data back. ADR-0425 D4 asks before that happens, but only in one place and for one
kind of data: the first SQL grant answers `409 runtime.sql_existing_data` while leftover
database data exists.

The security review of #2648 found what this leaves out (issue #2650):

- **Memory trees.** `/memories/agents/<id>`, `/memories/orchestrators/<slug>/plugins/<id>` and
  the claimed top-level trees are read by the reinstalled plugin from its first turn. D4 says
  memory does not count.
- **Rows in plugin-owned kernel tables** (`PLUGIN_OWNED_KERNEL_RELATIONS`). D4 counts them,
  but only at the SQL grant. channel-teams takes no SQL grant, so nobody is ever asked about
  its `teams_attachments` and `teams_conversation_refs` rows.
- **Object-store files** behind those rows (`teams_attachments.storage_key`,
  [ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md)). D4 says they do not
  count.

The plugin-data purge (`DELETE /plugin-data/:id`, ADR-0425 D2) refuses while the plugin is
installed (`409 plugin_data.installed`). "Delete instead" can therefore only be offered before
the install.

Where does the kernel ask the operator before a reinstalled plugin sees kept memory, kernel
rows and files, and what does the operator answer?

## Decision Drivers

- A reinstall must not attach old data silently (ADR-0425, driver 5). That holds for every
  store, not only for SQL.
- The operator needs the choice "adopt" or "delete first". The purge works only while the
  plugin is not installed.
- One question per door: the place that asks is the one every operator install passes.
- The check sits in the install path. It must be bounded and must not read contents.
- An adoption is on record with the operator who did it, like the SQL adoption in D4.
- An unreadable store is not "no data".

## Considered Options

- **A — The install job asks.** `POST /api/v1/install/plugins/:id` refuses with a summary
  while kept data exists, unless the operator says "adopt".
- **B — Ask at the first grant after the install,** like D4 does for SQL.
- **C — Only a note in the job's `activation_state`.**

## Decision Outcome

Chosen option: **A** (owner decision on issue #2650), because the install job is the one door
every operator install passes, and it is the last moment at which the purge can still run.

### D1 — Where the question is asked

- **`POST /api/v1/install/plugins/:id`.** The install job is the one door every operator
  install passes. Hub install and ZIP upload only ingest a package
  ([ADR-0048](0048-one-ingest-pipeline-and-error-contract.md)); they do not install it.
- **Order.** The check runs after the existing install gates (already installed,
  compatibility, kind, confirmations, dependencies, capability) and before the job is
  created. A request that fails an earlier gate gets that gate's answer and no data summary.
- **Again at configure.** `POST /api/v1/install/jobs/:id/configure` runs the check again right
  before the plugin is registered. A job created while nothing was kept may be configured
  after another installation of the same id came and went. If data is kept now and the job's
  operator did not adopt, the job is cancelled and the answer is the same
  `409 install.kept_data`; the install starts over. An adopting job records what is kept at
  that moment. A failed read answers 503 and leaves the job open.
- **Profile apply** (`middleware/src/routes/profiles.ts`) registers plugins directly, without
  the install job. A plugin with kept data is skipped there with reason `kept_data`. The
  operator installs it through the install flow and answers the question there. A check that
  fails or runs out of time also skips the plugin, with `kept_data: null`; a profile apply
  never answers 503 for it.
- **Out of scope:** boot seeding of bundled built-ins and provider switches. Neither is an
  operator install of a removed plugin. A built-in the operator uninstalled is recorded as an
  opt-out and is not seeded again
  ([ADR-0047](0047-built-in-plugins-seeded-reconciled-sticky-uninstall.md)).

### D2 — What counts as kept data

- **Memory trees:** the set ADR-0425 D1 lists. `/memories/agents/<id>`,
  `/memories/orchestrators/<slug>/plugins/<id>` for every slug, and the top-level trees the
  plugin claimed
  ([ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md)).
- **Rows in the plugin's owned kernel tables** (`PLUGIN_OWNED_KERNEL_RELATIONS[<id>]`, e.g.
  channel-teams `teams_attachments`, `teams_conversation_refs`).
- **Object-store files behind those rows:** the number of rows that carry a storage key, in
  the tables `OBJECT_KEY_COLUMNS` names.
- **Not part of this question:** SQL relations, the archetype schema and its roles. They stay
  with the SQL-grant question of ADR-0425 D4 (`409 runtime.sql_existing_data`), which does not
  change.
- **Two questions for some plugins.** A plugin with owned kernel tables and a SQL grant
  (dev-platform) is asked at the install and again at the SQL grant. This is accepted: both
  answers are explicit, and each covers data the other does not show.

### D3 — A bounded scan

- **Memory is an existence scan.** `directoryExists` per candidate tree, a listing of the
  agent slugs under `/memories/orchestrators` and of the claim-record folder, and a read of
  the claim records. No sizes, nothing read or listed below a plugin's tree.
- **Kernel rows are counted exactly** under the same short count timeout the purge preview
  uses, and fall back to the planner estimate only when that count does not finish. A plugin
  owns at most a handful of kernel tables, and a stale estimate of 0 must not hide rows. This
  departs from ADR-0425 D1, which uses estimates only for the install hint and the grant
  check.
- **An estimated row count counts as rows,** whatever its value: a stale `reltuples` of 0
  must not hide rows. A count the planner has never made is `null` and counts as rows too.
- **The file count is exact** under the same short statement timeout. If the count does not
  finish, it is reported as unknown (`null`), which counts as files. Any other error of that
  count is a failed read (503).
- **Time budget.** The whole check runs under a budget of 10 s. The fallbacks above apply
  while the budget lasts; a plugin with many owned tables on a slow database can still run
  out of it, and then the answer is 503.
- **No memory store configured** means there is no memory to adopt. It counts as "none".
- **Fail closed.** A read that fails or runs out of time answers
  `503 install.kept_data_unreadable`. No job is created.

### D4 — The answer

- **`409 install.kept_data`** with the body

  ```json
  {
    "code": "install.kept_data",
    "message": "…",
    "details": {
      "kept_data": {
        "memory_trees": [{ "path": "…", "kind": "…" }],
        "kernel_tables": [{ "name": "…", "rows": 0, "estimated": false }],
        "object_files": 0
      }
    }
  }
  ```

  `kind` is `plugin_wide`, `agent_scope` or `claimed_tree`. `rows` is a number or `null`;
  `object_files` is a number or `null`. The body carries names, paths and counts only, never
  contents.
- **The operator has two ways on:**
  - send the same request again with `adopt_kept_data: true` in the body. The job is created,
    and the plugin will see the old data;
  - delete the data first through the plugin-data purge (ADR-0425 D2), then install.
- **`adopt_kept_data` without kept data is ignored.**

### D5 — Audit

- The `plugin.install` audit row of a job that adopted kept data carries
  `after.adopted_kept_data` with the same summary (paths and counts). The adoption is on
  record with the operator who did it, like `after.sql.adopted_existing_data` in ADR-0425 D4.

### D6 — Contract

- Two new stable codes in the install error body (`{ code, message, details? }`, the shape
  `InstallError` answers with; the route writes both directly):

  | Code | Status | When |
  |---|---|---|
  | `install.kept_data` | 409 | kept data exists and the body does not say `adopt_kept_data: true` |
  | `install.kept_data_unreadable` | 503 | the check failed or ran out of time; no job is created |

- The operator UI (`byte5ai/idaria-admin`, separate PR) localizes both codes. On
  `install.kept_data` it offers "adopt" or "delete first"; "delete first" opens the existing
  purge dialog (ADR-0425 D6).
- `@idaria/plugin-api` does not change.

### Consequences

- 🟢 **Good:** An operator install no longer adopts memory trees, kernel rows or files without
  a question. channel-teams, which takes no SQL grant, is now asked at all.
- 🟢 **Good:** One question per door. The install asks about what the plugin sees at once; the
  SQL grant asks about what it sees after the grant.
- 🟢 **Good:** "Delete first" is offered while the purge can still run.
- 🟢 **Good:** Every adoption is in the audit trail with the operator and the summary.
- 🔴 **Bad (accepted):** A plugin with a SQL grant and owned kernel tables is asked twice (D2).
- 🔴 **Bad (accepted residual risk):** There is a gap between the check (the 409, or the
  adopting request) and the activation. The check at configure (D1) narrows it to the time a
  single configure request takes; within it the summary can still change through a purge or
  a manual edit.
- 🔴 **Bad (accepted):** A memory store that is not published yet (boot, a backend switch)
  reads as "no memory" (D3), so such a moment asks nothing about memory.
- 🔴 **Bad (accepted residual risk, unchanged from ADR-0425):** A bundled plugin on the dated
  SQL ramp (`LEGACY_SQL_GRANTS_2026_08_20`) still adopts its SQL data unasked. It has no grant
  step.
- 🔴 **Bad (unchanged from ADR-0425):** Knowledge-graph entities and facts the plugin wrote are
  not covered: not by the purge, and not by this question.
- 🔴 **Bad:** An unreadable memory store or database blocks the install
  (`503 install.kept_data_unreadable`) until the store answers again.
- ⚪ **Neutral:** A profile apply can end with skipped plugins (`kept_data`). The operator
  installs those by hand.
- ⚪ **Neutral:** The operator UI needs the two codes and the two actions before the 409 is
  more than an error message there.

## Pros and Cons of the Options

### A — The install job asks

- 🟢 The question comes before the plugin can read anything.
- 🟢 The purge is still allowed at that moment, so "delete instead" is a real choice.
- 🟢 Covers plugins that never take a SQL grant.
- 🔴 A second question at the SQL grant for plugins that have both kinds of data.
- 🔴 A scan in the install path: it needs a budget and a fail-closed answer.

### B — Ask at the first grant after the install

- 🟢 Same place and same pattern as ADR-0425 D4.
- 🔴 The data is already visible to the installed plugin when the question comes.
- 🔴 Deleting then needs an uninstall first, because the purge refuses an installed plugin.
- 🔴 A plugin that needs no grant is never asked.

### C — Only a note in `activation_state`

- 🟢 Smallest change; no new codes.
- 🔴 A note is not a question. It gives no confirm-or-delete choice, which is what issue #2650
  asks for.
- 🔴 The adoption has already happened when the operator reads the note, and no audit row
  names it.

## More Information

- Issue #2650; follow-up from the security review of #2648.
- [ADR-0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md)
  (kept data, the purge, the SQL-grant question),
  [ADR-0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md)
  (the user purge reaches kept plugin data),
  [ADR-0048](0048-one-ingest-pipeline-and-error-contract.md) (ingest and the error body),
  [ADR-0047](0047-built-in-plugins-seeded-reconciled-sticky-uninstall.md) (built-in opt-outs),
  [ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md) (claimed memory
  trees), [ADR-0255](0255-granted-graphpool-covers-only-the-plugins-own-tables.md)
  (plugin-owned kernel tables),
  [ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md) (object store).
- Implementation pointers:
  - `middleware/src/routes/install.ts` — body field `adopt_kept_data`, the two codes;
  - `middleware/src/plugins/installService.ts` — the gate before the job is created, the
    audit field;
  - `middleware/src/platform/pluginDataService.ts` — new `keptData`;
  - `middleware/src/platform/pluginKeptData.ts` — summary type, `hasKeptData`, time budget,
    file count;
  - `middleware/src/platform/pluginDataMemory.ts` — the existence scan;
  - `middleware/src/routes/profiles.ts` — skip reason `kept_data`.
