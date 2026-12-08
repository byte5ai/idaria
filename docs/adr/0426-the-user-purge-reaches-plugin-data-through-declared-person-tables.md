# 0426 — The user purge reaches plugin data: plugins declare their tables and person keys, the kernel stores the declaration and executes it

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5); idaria maintainers
- **Supersedes:** — (extends [ADR-0186](0186-user-purge-erases-one-person.md) and
  [ADR-0262](0262-user-purge-covers-linked-identities-and-ends-account-sessions.md); closes a
  residual risk of [ADR-0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md))

## Context and Problem Statement

The user purge (ADR-0120, ADR-0186, ADR-0262) erases one person from memory, graph, datasets,
processes, identities and sessions. It does not reach data plugins own:

- tables a plugin creates through its migrations
  ([ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md)),
  under its prefix `plg_<folded>_` or outside it (channel-teams' `teams_question_cards`);
- tables a plugin creates at runtime (integration-notion's `notion_pages`);
- the plugin-owned kernel tables (`PLUGIN_OWNED_KERNEL_RELATIONS`: `teams_attachments` with
  files in the object store, `teams_conversation_refs`, `dev_*`);
- archetype schemas ([ADR-0166](0166-archetype-plugin-database-roles-are-opt-in.md));
- the plugins' memory trees
  ([ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md)).

An inventory of the Hub plugins found person keys in several forms (`user:<channel-user-id>`
principals, idaria user ids, AAD object ids inside a jsonb conversation reference, e-mail
addresses), plain personal columns (display name, e-mail, file name) and free text.
ADR-0425 keeps all of this after an uninstall, so the data of a removed plugin must stay
reachable too. ADR-0425 also left tables created at runtime unattributed "until plugins
declare their tables (ADR-0426)".

How does a user purge find and erase one person's rows in data only the plugin understands,
also when the plugin is not installed any more?

## Decision Drivers

- ADR-0120: preview and delete select by one plan; the audit row is written first.
- ADR-0425: plugin data outlives the uninstall. Code of an uninstalled plugin does not run.
- A plugin author knows the columns; the kernel does not. The kernel knows the person's
  identities; a plugin sees one form of them at most.
- Group data (a decision, a closing, a vote count) belongs to the other participants too:
  it must lose the person, not disappear (precedent: shared memory is de-owned, ADR-0186).
- No plugin text reaches SQL as code. Identifiers are validated; values are bound.
- An operator must see what the purge cannot reach. Silence reads as "erased".
- `@idaria/plugin-api` is published under semver
  ([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md),
  [ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md)):
  the contract is additive.

## Considered Options

- **A — Declaration in the manifest, executed by the kernel.** The plugin declares its
  tables, the person key columns and what happens to a matching row; the kernel stores the
  declaration and runs the SQL itself.
- **B — A plugin hook** (`onUserPurge(identities)`), the plugin deletes its own data.
- **C — Both:** declaration for SQL, plus a hook for what a declaration cannot express.
- **D — No contract:** the operator deletes the whole data of a plugin (ADR-0425) or
  nothing.

## Decision Outcome

Chosen option: **A**. The declaration is the only way that works for an uninstalled plugin,
gives preview and delete the same selection, and keeps the transaction and the audit row in
the kernel. A hook (C) is not excluded for later; this ADR does not add one.

### D1 — The declaration (`permissions.sql.tables`, plugin-api 1.137.0)

```yaml
permissions:
  sql:
    ledger: plg_acme_tool_migrations
    tables:
      - name: plg_acme_tool_contributions      # deleted with the person
        person:
          keys: [{ column: participant_principal, form: principal }]
          action: delete
      - name: plg_acme_tool_participants       # group data: the row stays, the person goes
        person:
          keys:
            - { column: principal_id, form: principal }
            - { column: email, form: email }
          action: anonymize
          set: { principal_id: pseudonym, display_name: { value: "removed" }, email: null }
          free_text: [note]
      - name: acme_meeting_states              # person key inside jsonb
        person:
          keys: [{ column: state, json_path: [organizer, aadObjectId], form: aad_object_id }]
          action: delete
      - name: notion_pages                     # created at runtime, no person data
        person: none
  memory:
    person_paths: ["pairings/{channel_user_id}.json"]
```

- **A plugin lists every table it owns**, also those without person data (`person: none`).
  A table that is the plugin's by ADR-0425 evidence and is not listed counts as
  *undeclared* (D6).
- **Who may declare tables.** Only a plugin that declares database access (`permissions.sql`
  with its ledger, ADR-0050) or owns its database (ADR-0166). The kernel runs the statements
  under its own role, so a declaration must not reach further than the plugin's own database
  access: `sql.tables` from any other plugin fails the activation (`sql_not_declared`), and a
  stored row of a version without database access (shared schema, no ledger) is skipped at plan
  time and reported unreachable (`sql_not_declared`). Memory paths need no database access.
- **Which names a plugin may declare.** A name under its own prefix, a name its applied
  migrations create (ADR-0425 rule (b)), or a name outside every `plg_` prefix. Never a
  kernel relation, never a name under another plugin's prefix, never a name another
  plugin's evidence or declaration claims (then it is *contested* and no purge touches it).
  Evidence here is every name another catalog package's migration files create, applied or
  not (as ADR-0425's `claimantsOf`; no ledger read, so nothing can fail open). For a name
  outside the declaring plugin's prefix, evidence nobody could read counts as a claim: the
  catalog scan failed, or another package with database access has migration files the
  scanner cannot read. The cost is a table named unreachable, never a blocked erasure.
  Among declarations, only one with person keys claims a table for the user purge:
  `person: none` says there is nothing to erase, so it never makes another plugin's keyed
  declaration contested (ADR-0425 differs, D2).
  **Prefix of a prefix:** a name under the plugin's own prefix that also sits under a longer
  prefix of another plugin the kernel knows (`plg_acme_tool_x_votes` for `@acme/tool` once
  `@acme/tool-x` is known; known = catalog, SQL grants, stored declarations, the kernel's own
  declarations) is the other plugin's: refused at activation (`foreign_prefix`), `contested` at
  plan time. The longest matching prefix owns a name: a shorter prefix never takes one
  (`plg_acme_tool_x_votes` stays `@acme/tool-x`'s while `@acme/tool` is known), and at plan time
  another id whose prefix folds to the same text (`@a/b`, `a-b`) leaves the name to neither.
  For a plugin that owns its database (ADR-0166) unqualified names are tables of its schema.
  They belong to the plugin's migration role, of which the kernel is a member
  `WITH SET TRUE, INHERIT FALSE`: the kernel counts and writes them under
  `SET LOCAL ROLE <migration role>` and `RESET ROLE` afterwards, and repeats the grant before
  the purge's statements as ADR-0425's purge does.
- **Keys.** `column` (identifier, `^[a-z_][a-z0-9_]{0,62}$`), optional `json_path` (a list of
  object keys, at most one `"*"` for an array level), and a `form` from the closed list in
  D3. A row matches when any key matches. A key on a json/jsonb column needs a `json_path`
  (the column's text is JSON and never equals a value: `json_column_without_path`); a key on
  an array column is not matched (`array_column`). Both are found at plan time (D4).
- **Actions.** `delete` removes the row. `anonymize` keeps it and applies `set` to named
  columns: `null`, `{ value: "<text>" }` (bound as a parameter) or `pseudonym`. Under
  `anonymize` every key column needs a `set` entry; a declaration without it is invalid. A
  key with a `json_path` is replaced as a whole column only (`null` or a value): the kernel
  does not rewrite inside jsonb.
- **`pseudonym`** is one random value per purge run (`purged:<random>`, 29 characters), the
  same in every table of that run, so a person's rows in group data still belong together. It
  is written nowhere else: not to the audit row, not to a log.
- **What `set` must fit**, checked at plan time against the live table, else the table is
  unreachable for this purge (D4):
  - a replacement longer than a `varchar(n)`/`char(n)` column → `set_too_long`;
  - a unique index (primary key, unique constraint) over a column `set` writes a fixed
    `{ value }` into — or a `null` under `NULLS NOT DISTINCT` — and over no pseudonym column →
    `set_unique_conflict`: the second person anonymised into the same group collides
    (23505), whatever this run holds;
  - a unique index over a pseudonym column collides only when two of this run's matched rows
    agree on its other columns (a person matched once by principal and once by e-mail in the
    same meeting); the plan checks that on the data and reports `set_unique_conflict` for that
    purge only. The common case — one row per person and group — runs. When that check itself
    fails (a timeout, a privilege), the table is skipped for that purge
    (`unique_check_failed`): a collision nobody ruled out would fail with 23505 and roll back
    the whole plugin layer. Expression parts of an
    index are not evaluated; a collision there still fails the purge with 23505 and the table.
- **`free_text`** names columns that hold prose. The kernel does not search them (D3).
- **Statement order is the order of the list.** The kernel does not sort by foreign keys;
  the author lists child tables first.
- **Plugin-owned kernel tables are declared by the kernel**, in code next to
  `PLUGIN_OWNED_KERNEL_RELATIONS`, in the same shape. The kernel created these tables and
  knows their columns, and they hold data on instances where the plugin was removed before
  this ADR. A manifest that names one of them is refused.
- **Validation.** The shape is validated when the manifest is loaded; a malformed
  declaration fails the activation with a reason for the author, like a malformed handoff
  plan (ADR-0050). The registry records it with the activation code `person_data_invalid`, so
  readiness and the admin UI show it. Whether tables and columns exist is checked when a purge
  is planned (runtime-created tables do not exist before the first run).
- **No effect on old kernels.** A kernel before this ADR ignores the key.

### D2 — Where the declaration lives

A new kernel table `plugin_person_data_declarations` (migration 0149, core series): one
row per plugin and target (`table` or `memory_path`), with the declaration as jsonb, the
plugin version that declared it and `withdrawn_since`.

- **Written at activation**, after the plugin's migrations ran and before `activate()`, for
  every plugin with a declaration. Not at grant time: bundled plugins on the dated ramp have
  no grant row, and the grant row is deleted with the uninstall.
- **Before the database is bound.** The kernel's pool is published by a plugin; one that
  activates earlier finds no database. The write is then kept (the latest per plugin) and
  runs on the store's first call with a database — the next activation or the purge's read,
  which writes the kept ones first. The log says `NOT stored yet` (WARN), never "stored". The
  store cannot tell "not yet" from "no database at all", so failing the activation instead
  would break every declaring plugin on a boot without Postgres, where there are no plugin
  tables to reach. A kept write that fails stays kept and is tried again on the next call;
  until it is written the store's read names the plugin, and the purge warns
  `plugin_data_declarations_pending` (preview `declarationsPending`, audit
  `pluginDeclarationsPending`). A warning, not a stop: what is stored for the plugin is still
  checked against the live tables, so what runs is safe, and only its reach may lag its code;
  stopping would block every erasure on a write the operator cannot fix from the purge (D4:
  one broken plugin must not block an erasure).
- **It survives the uninstall.** Only the plugin data purge of ADR-0425 deletes a plugin's
  rows from it, in its transaction.
- **Reads flush the lazy store.** Every read of the store (the user purge's plan and ADR-0425's
  `GET /plugin-data`, `GET /plugin-data/:id` and the purge) writes the kept declarations first.
  A GET that writes is accepted: it only stores what an activation already decided.
- **Versions.** The version activated last wins, per target. A target a newer version no
  longer declares keeps its last declaration, marked withdrawn, and the purge keeps using it
  while the relation exists. A downgrade is an activation like any other.
- **ADR-0425 reads it too:** a declared table is evidence (e) for attribution, withdrawn rows
  alike while the relation exists. Under the plugin's prefix it is attributed (evidence
  `declaration`); outside the prefix it is `named_outside_prefix`, kept by default and
  includable by name, like a name from a migration file — never attributed automatically. An
  includable entry carries `evidence` (`migration`, `ledger`, `declaration`, or `null` for a
  name under the prefix without evidence), so the operator sees when only the author's
  declaration stands behind a name; the preview digest binds it. It
  is contested when another plugin's evidence or declaration names it too, when it lies under
  an installed plugin's prefix, or when only the declaration names it and it lies under a
  longer (or the same folded) prefix of another known id (`foreign_prefix`, D1). **For
  ADR-0425 every stored table declaration claims, `person: none` and withdrawn ones included:**
  its purge drops whole tables, so failing closed is the safe side, unlike the user purge (D1).
  A row counts as the plugin's **own** evidence only with a SQL ledger: a plugin without
  database access declares no table (D1, `sql_not_declared`), so its row claims against
  others but names nothing it may include. A plugin with a stored declaration
  is a known id of ADR-0425; a failed read of the declarations marks the known ids incomplete,
  and that purge is refused. Tables in a plugin's own schema are not evidence there: the schema
  goes whole. Declared tables count as the plugin's existing data for ADR-0425's other readers
  too: the first SQL grant answers `409 runtime.sql_existing_data` over them, and the install
  hint (`hasLeftoverSqlData`) reports them.
- **ADR-0425's purge deletes them:** `DELETE /plugin-data/:id` deletes the plugin's rows of
  `plugin_person_data_declarations` in its transaction, after its audit row. The inventory
  (preview, the audit row's `before`) carries the count as `person_data_declarations`, counted
  inside the inventory's transaction with the DELETE's own predicate (every row of the plugin,
  withdrawn and malformed ones included), so preview, digest, audit row and DELETE agree; the
  result and the follow-up audit row carry `person_data_declarations_deleted`. The listing
  (`GET /plugin-data`) shows a plugin whose only leftover is its declarations, with the count.
  A plugin whose newest declaration the lazy store still keeps unwritten is refused with
  `409 plugin_data.declarations_pending` (the preview warns `declarations_pending`): deleting its
  rows would let that write recreate them after the purge. Refused rather than discarded: every
  read retries the write, so the state clears on its own unless the table cannot be written,
  and then the purge's DELETE would fail as well.
- **Without Postgres** there are no plugin tables. Memory path declarations are then read
  from the manifests of the installed plugins.

### D3 — Which identities are matched

The plan of the purge already resolves the person (`resolveUserSelector`,
`listUserChannelIdentities`, accounts, e-mails). From it the kernel builds one value set per
form; a key matches by equality against its set (`= ANY($n)`), e-mail without case.

| Form | Values |
|---|---|
| `idaria_user_id` | the idaria user id |
| `account_id` | `users.id` of the person's `web` identities |
| `channel_identity` | `<kind>:<id>` of every linked identity |
| `channel_user_id` | the raw channel user id of every identity; optional `channel: <kind>` narrows it |
| `aad_object_id` | the ids of the person's Teams identities |
| `principal` | `user:<channel-user-id>` (ADR-0032), per identity |
| `routing_principal` | the routing form of spec 2042 §5.3 (`user:<kind>-user:<id>`, `user:<e-mail>`) |
| `email` | the purge's person e-mails (ADR-0417 rule) |

- A selector `<kind>~<id>` the graph knows no person for still yields `channel_identity`,
  `channel_user_id` and `principal` from the selector itself, so a channel-only person a
  plugin stored is reached.
- **jsonb.** The kernel builds the path from validated key segments and compares the
  extracted text with the value set. No plugin string is concatenated into SQL.
- **Free text is not searched.** A name inside prose cannot be matched reliably; a `LIKE`
  search would delete the wrong rows and miss others. Free text in a row matched by a key
  goes with the row (`delete`) or with its `set` entry (`anonymize`). Free text in other
  people's rows stays. The preview says so per plugin (`plugin_free_text_not_searched`,
  tables and columns named).
- **Identifiers that are no idaria identity** (a GitHub login in `dev_*`, a Pleo employee id
  without a linked identity) are not matched. A plugin that needs them matched stores an
  idaria form next to them.

### D4 — Plan, preview, audit, transaction

- **One plan.** `planPurge` gains a plugin part: per plugin and table the action and the
  number of matching rows, the object keys behind them, the memory paths, and the list of
  what cannot be reached (D6). The preview returns it; the delete resolves it again
  (ADR-0120). Counts are exact, each under a `statement_timeout` of 5 s
  (`PLUGIN_PURGE_COUNT_TIMEOUT_MS`). A count that fails (the budget, a privilege) is `null`
  and named — warning `plugin_count_failed` with plugin, table and SQLSTATE class, in the
  preview (`countFailed`) and the audit row (`pluginCountFailed`); the delete still runs that
  table.
- **Preview and result.** The preview's `pluginData` block: `rowCount`, `tables` (plugin,
  table, action, rows, `withdrawn`), `unreachable`, `undeclared`, `countFailed`,
  `declarationsPending` (D2), `ledgerUnreadable`, `evidenceUnavailable` (D6), `freeText`
  (plugin, table, columns), `fileCount`,
  `memoryPathCount`, `memoryPaths` (per plugin). The
  delete's `pluginData`: `rowsDeleted`, `rowsAnonymized`, `tables`, `unreachable`,
  `undeclared`, `filesDeleted`, `filesLeft` (a count), `memoryPathsDeleted`.
- **Audit first, unchanged.** The `started` row carries the planned plugin counts; the final
  row the deleted and anonymised counts per plugin and table and the unreachable list. No
  value, no pseudonym, no object key (files left are a count: keys carry conversation ids).
  The memory paths count as deleted only after the scratch step deleted them.
- **The plugin layer runs first and in one transaction** over all plugins and tables, with
  the lock of ADR-0425 D3 per plugin (`PLUGIN_NAMESPACE_LOCK_NS`, keyed by
  `pluginNamespaceLockKey`, then the ledger lock) and the timeouts of the migration runner.
  **Several plugins' locks in one transaction.** ADR-0425 D3 says no path holds a plugin's
  namespace lock and waits for another plugin's. The user purge's plugin layer is the one path
  that does: it takes the namespace and ledger locks of every plugin it touches, always in
  plugin-id order (namespace before ledger per plugin). Every other path (migration runner,
  archetype setup, ADR-0425's purge) holds one plugin's locks only, and two user purges take
  theirs in the same order, so they wait for each other. One cycle stays possible: two plugins
  that share a ledger name share its ledger lock, so another path holding one plugin's
  namespace lock and that ledger lock can meet the user purge in the opposite order. The
  `lock_timeout` of the plugin layer (or Postgres' deadlock detection) ends it, and the purge
  answers `plugin_data_busy`; nothing was deleted. ADR-0425 stays as it is; this note is its
  exception. If a statement
  fails (a foreign key, a timeout), the transaction rolls back, the purge stops with nothing
  deleted in any layer — HTTP 500 `plugin_data_purge_failed` — and the audit row says
  `failed` with the plugin, the table or step (lock, role, object references) and the
  SQLSTATE, never a value. A lock held elsewhere (`lock_timeout`, 55P03) answers HTTP 409
  `plugin_data_busy`, naming the plugin and the lock: nothing was deleted, try again. The
  purge can be repeated.
- **What is known to be unreachable at plan time** (table contested, declared column
  missing, a key or `set` the column cannot take, a unique-index conflict or a unique-index
  check that failed, a declaration without database access, declaration withdrawn and no
  longer fitting) does not block the purge. It is listed in the preview,
  skipped, and recorded in the audit row. One broken plugin must not block an erasure.
- **A running plugin is not told.** It may hold the person in process memory and write a row
  again. Accepted for now (see Consequences).

### D5 — Memory trees and object-store files

- **Memory.** `permissions.memory.person_paths` lists path templates relative to the
  plugin's own trees (the tree set of ADR-0425 D1), each with one placeholder naming a form
  of D3. Matching files and subtrees join the scratch targets of the plan, so preview and
  delete count them. Delete only. A file that holds several people (one `members.json`) is
  not reachable and belongs in a per-person file or a table.
- **Placeholder rules.** At least two segments; exactly one placeholder, never in the first
  segment (that is the tree); no `.`/`..` or empty segment. The values of the case-insensitive
  forms (`email`, `aad_object_id`, `principal`, `routing_principal`) are filled in
  **lower-case**: a plugin writes those paths in lower case, or the purge does not find them.
  A value that is no plain path segment (`/`, `\`, control characters) is skipped.
- **Object-store files.** Only the kernel's own declaration of `teams_attachments` names a
  key column (`storage_key`). The keys of the matching rows are collected inside the
  transaction and deleted after the commit, with the rules of ADR-0425 D1: only keys under
  `TEAMS_ATTACHMENT_KEY_PREFIX`, none a remaining row or a kernel row still references;
  keys left in place are named in the audit row. One implementation for both purges
  (`pluginDataObjects.ts`); the user purge adds the remaining `teams_attachments` rows as a
  reference, because other people's rows stay. Plugins cannot declare object columns
  until a plugin has a declared key prefix of its own.

### D6 — Plugins that declare nothing

- A plugin (installed or not) that has data by the ADR-0425 inventory and no declaration
  for it is named in the preview: warning `plugin_data_undeclared` with the plugin ids and
  their table counts — "holds data this purge cannot reach". The same list is in the result
  and in the audit row. The purge runs.
- The plugin detail in the admin UI shows the state per table: declared, no person data,
  undeclared, contested.
- A removed plugin without a stored declaration is reached by installing a version that
  declares once, or by deleting its data (ADR-0425).
- Declarations for the Hub plugins are follow-up work in their repositories, not part of
  this ADR.
- **Which tables are the plugin's here.** Its `plg_` prefix (the longest matching one), its
  own schema, and — ADR-0425's evidence (b) — every table outside all known prefixes that the
  migration files its ledger records as applied create (channel-teams' `teams_question_cards`),
  installed or not, as long as the package is in the catalog. Such a table its declaration
  does not cover counts in `plugin_data_undeclared`. The plan reuses ADR-0425's scanner
  (`buildEvidenceIndex`, cached per file path, size and modification time) and ledger read;
  the files are read before the plan's read-only transaction. A table a plugin creates at
  runtime outside its prefix without declaring it stays invisible (no evidence).
- **D6 never stops an erasure.** Each ledger is read in a savepoint of its own under a short
  `lock_timeout` (`LEDGER_READ_LOCK_TIMEOUT_MS`, 500 ms). Any failure — a ledger locked
  elsewhere, the plan's statement timeout, a ledger dropped or altered, a privilege on a ledger
  in the shared schema — skips that plugin, logs the SQLSTATE class only and names it: warning
  `plugin_ledger_unreadable` (preview `ledgerUnreadable`, audit `pluginLedgerUnreadable`). A
  catalog scan that fails is named as `plugin_evidence_unavailable` (preview
  `evidenceUnavailable`, audit `pluginEvidenceUnavailable`); the plan then runs without
  evidence (b), and plugin-declared tables outside their prefix are `contested` (D1).

### Consequences

- 🟢 **Good:** One user purge reaches plugin tables, plugin-owned kernel tables with their
  files, and per-person memory files, for installed and removed plugins.
- 🟢 **Good:** Preview, delete and audit keep one selection; the plugin layer is atomic and
  fails before any other layer deleted something.
- 🟢 **Good:** Group data keeps its shape and loses the person.
- 🟢 **Good:** The declaration closes the ADR-0425 residual for runtime-created tables.
- 🟢 **Good:** The operator sees every plugin the purge cannot reach.
- 🔴 **Bad:** A declaration is the author's statement. A wrong or missing column leaves
  data behind that the preview reports as reached. Starter docs and a contract test in the
  plugin repositories are the mitigation.
- 🔴 **Bad:** Free text that names the person in other people's rows stays.
- 🔴 **Bad:** A table whose `set` a column or unique index cannot take (length, a fixed value
  in a unique index, two of the run's rows colliding) is skipped for that purge and only
  reported; the author fixes the declaration or the schema.
- 🔴 **Bad:** Until each Hub plugin ships its declaration, the purge only warns for it.
- 🔴 **Bad:** No conditions per row. The kernel's declaration deletes a
  `teams_conversation_refs` row whose reference names the person, also for a group
  conversation; the bot learns the reference again with the next message there.
- 🔴 **Bad:** A running plugin can write the person back from process memory, and data a
  plugin keeps in shared memory files or in an external system is out of reach. A purge
  notification hook would address both; it needs its own decision.
- 🔴 **Bad:** A manifest can declare a table outside every prefix that is not its own. The
  purge then deletes the purged person's rows there, under the kernel's role. Only a plugin
  that declares database access (`permissions.sql`, ADR-0050) or owns its database
  (ADR-0166) may declare tables (`sql_not_declared` otherwise); such a plugin already reaches
  those tables with its own SQL access (on the shared pool, ADR-0411), so the declaration
  gives it no table it could not already write. Kernel relations and names with other
  evidence are excluded.
- 🔴 **Bad (accepted):** Because every stored declaration claims its table for ADR-0425, a
  plugin can declare another plugin's table outside that plugin's prefix and so make it
  `contested`: that plugin's purge then keeps the table instead of dropping it, until an
  operator includes it by name or the claimant's declaration rows go with its own purge. It
  fails closed — data stays, nothing extra is deleted — so this is accepted.
- ⚪ **Neutral:** One migration, one additive plugin-api minor, a kernel declaration for
  `teams_*` and `dev_*`, admin UI work in `byte5ai/idaria-admin`, starter docs.

## Pros and Cons of the Options

### A — Declaration, executed by the kernel

- 🟢 Works without plugin code: removed, inactive and errored plugins are covered.
- 🟢 One transaction, one audit row, preview equals delete.
- 🟢 Feeds ADR-0425 attribution.
- 🔴 Limited to what the shape expresses: equality on keys, column-level replacement.
- 🔴 A new manifest contract to version and document.

### B — Plugin hook

- 🟢 Any logic, any store, also external systems and process memory.
- 🔴 Does not run for an uninstalled or inactive plugin, which ADR-0425 makes the normal case.
- 🔴 The kernel cannot show a preview it can vouch for, nor roll back; every plugin
  re-implements matching the identity forms.

### C — Both

- 🟢 Covers what A cannot.
- 🔴 Two paths to test and to explain; the hook's result is not part of the transaction.
  Better added when a plugin needs it than now.

### D — No contract

- 🟢 Nothing to build.
- 🔴 An erasure request means deleting a plugin's whole data, for everyone, or not at all.

## More Information

- Related: ADR-0120, ADR-0186, ADR-0262 (user purge); ADR-0425 (plugin data, attribution,
  locks, object files); ADR-0050, ADR-0166, ADR-0255 (plugin database);
  ADR-0256 (plugin memory trees); ADR-0032 (principal form); ADR-0411 (plugins run in the
  kernel process); ADR-0430 (another plugin declaration the operator sees).
- Code to change: `middleware/src/routes/memoryPurge.ts` (`planPurge`, `countPlan`,
  `executePlan`, warnings), `middleware/src/services/memoryPurgeUser.ts`,
  `middleware/src/services/memoryPurgeAudit.ts` (counts in the existing jsonb columns),
  `middleware/src/plugins/pluginSqlBoot.ts` (store the declaration),
  `middleware/src/platform/kernelSqlRelations.ts` (kernel declarations),
  `middleware/src/platform/pluginDataAttribution.ts`, `pluginDataService.ts`,
  `pluginDataPurge.ts` and `pluginDataObjects.ts` (ADR-0425, K5),
  `middleware/packages/plugin-api/src/pluginContext.ts` (`SqlPermission.tables`).
- Settled in the implementation (`middleware/src/platform/kernelPersonData.ts`):
  `teams_attachments.user_id` holds the sender's AAD object id (channel-teams
  `teamsBot.ts` → `persistTurn`), form `aad_object_id`; `teams_conversation_refs.ref` names
  the sender at `user.aadObjectId`. The `dev_*` actor columns (`created_by`, `resolved_by`,
  `principal_ref`, `granted_by`) hold the session `sub` of dev-platform's admin routes (the
  Entra object id, or the lower-cased e-mail of a local sign-in) or the raw turn user id of a
  chat job (AAD object id, idaria user id, channel user id); the kernel matches all four forms
  and anonymises (owner decision 3). For the Entra case the purge adds the Entra object ids of
  the person's accounts to the `aad_object_id` set. `dev_repos.allowed_launchers` holds role
  keys, not people (dev-platform's `isPermittedLauncher` matches the caller's role only);
  `dev_job_events.payload` and `dev_job_artifacts.content` are prose without a person key and
  are named in `plugin_free_text_not_searched`. A malformed declaration fails the activation
  with `person_data_invalid`.
- **K5 — integration with ADR-0425 (#2648) — done:** (a) a declared table is evidence (e)
  of the ADR-0425 inventory (`pluginDataAttribution.ts`, `pluginDataService.ts`, D2);
  (b) ADR-0425's plugin data purge deletes the plugin's rows of
  `plugin_person_data_declarations` in its transaction (`pluginDataPurge.ts`, D2); (c) D6
  for tables outside the prefix, from evidence (b) (`pluginPersonDataCatalog.ts`, D6);
  (d) the note on several plugins' locks is in D4, not in ADR-0425 D3. The user purge uses
  ADR-0425's lock keys and object-store rules instead of its own copies.
- Follow-ups outside this ADR: declarations in agent-facilitator, integration-pleo,
  channel-teams, dev-platform (plugin tables only), integration-notion; channel-telegram's
  pairings as per-person files; the token finding in idaria-x; the admin UI's copy for the
  activation code `person_data_invalid`, the warnings `plugin_count_failed`,
  `plugin_data_busy`, `plugin_data_declarations_pending`, `plugin_ledger_unreadable`,
  `plugin_evidence_unavailable`, ADR-0425's `plugin_data.declarations_pending`, and the
  `evidence` of includable entries.
