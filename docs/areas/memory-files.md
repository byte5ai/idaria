# Memory — rules (dataset date ranges, process ids, appends, chat-history purge, chat ids, plugin memory labels, dataset routes and import)

<!-- Part 5 of the memory spec; see memory.md for the parts. -->

**Code:** `packages/plugin-api/src/{knowledgeGraph,processMemory,pluginContext}.ts`, `packages/harness-knowledge-graph-neon/src/processMemoryStore.ts`,
`…/harness-agent-runtime/src/{chatSessionStore,sessionLogger}.ts`, `…/harness-agent-runtime/src/discretion/{labelledMemoryStore,labelledProcessMemory}.ts`,
`src/plugins/routines/sessionTranscripts.ts`, `src/platform/boundedGraphServices.ts`, `src/routes/datasets.ts`,
`…/harness-agent-runtime/src/{datasetImport,datasetCsvDialect}.ts`, `…/harness-agent-runtime/src/tools/queryDatasetTool.ts`

## Dataset date ranges

<a id="mem-28"></a>**MEM-28** — A `date` cell and a range bound (`gt`, `gte`, `lt`, `lte`) compare as wall-clock timestamps:
a date-only value is its midnight, a trailing `Z` is read as wall clock (`DATASET_DATE_VALUE_PATTERN`,
`datasetDateTime`); both backends return the same rows. A bound must be an ISO date or datetime (`yyyy-mm-dd`,
`yyyy-mm-ddThh:mm[:ss[.f]][Z]`) and a real calendar date, else `invalid_date_value`. Range ops apply to `number` and `date`
columns only (`op_type_mismatch`); a column holding an `enc1:` cell is refused for every filter op (`encrypted_column`),
ranges included ([PRV-14](privacy-provenance.md#prv-14)). A cell not in stored ISO form never matches a range and does not
fail the query. Accepted: an encrypted date column cannot be filtered; rows imported before #1845 with non-ISO dates drop
out of ranges until re-imported.
*Source: ADR 0267.*

## Process ids

<a id="mem-29"></a>**MEM-29** — A process id is opaque: `newProcessId()` mints `process:<uuid>` on `write`, stable across
edits, carrying nothing of title or scope (the scope is a column); `buildProcessId` is deprecated and the
`processMemory@1` invariant reads "id is opaque". Graph migration 0040 gave every non-opaque process a new id, moved its
`process_history`, kept the old id in `processes.legacy_id` (unique per tenant), idempotently. The Neon store resolves
`get`, `edit` and `history` by either id and returns `legacyId`. The labelled `processMemory` reads discretion labels
under the current and the legacy id; new writes label the new id; `discretion_labels` is not rewritten. A slug id an older
build writes later is re-keyed on every boot without blocking activation; a slug another process already holds as
`legacy_id` is not claimed twice (that row gets an opaque id without `legacy_id`). Accepted: the same title no longer
yields the same id (duplicates are caught by embedding dedup); label reads of old processes look up two ids; a user
purge deletes processes but not their discretion labels.
*Source: ADR 0295; ADR 0118.*

## Appends

<a id="mem-30"></a>**MEM-30** — `MemoryStore.appendFile?(path, content)` appends without reading and creates a missing
file (Postgres in one statement, `content || $2`; in memory in place); `appendToMemoryFile` is the one caller helper and
falls back to read and write when a store lacks it; the labelled and scoped stores apply the same checks as their
`writeFile`, other decorators use the fallback (the plugin-facing stores expose none). `SessionLogger` appends each turn
to the day's transcript and writes the header only for a new file; it removes a withheld answer (TRN-13) through
`writeFileIfUnchanged(path, expected, content)` where the store offers it (Postgres, one `UPDATE … WHERE content = $2`;
passed through by the labelled store), which writes only while the file still holds what was read. A routine delivery
into a web chat is one JSON line `{ message, at }` appended to `/memories/chat-sessions/<id>.deliveries.jsonl`; the chat document is only checked for
existence. `get` and `list` return the document plus journaled deliveries it does not hold yet (matched by message id,
`at` bumps `updatedAt`); the next `save` (under the session lock, from a `get`) writes the merged document and drops the
journal in one transaction where the store offers `writeFileAndDropFile` (Postgres, passed through by the labelled store;
ADR 0482), so a reset drops journaled deliveries; `delete` removes the journal with the document; a corrupt journal line is
skipped with a warning. Accepted: until the next save deliveries live in two files; a Postgres row still grows per
append; the session lock is per process (two processes can lose an append); a delivery into an unparseable chat is
dropped by the next client PUT.
*Source: ADR 0322.*

## Chat-history purge on deletion

<a id="mem-31"></a>**MEM-31** — Deleting a web chat or a routine purges its chat history in the graph.
`ChatHistoryPurgeFilter.chatScopes` takes unqualified scope keys (a node matches its bare key or
`<agent>::<key>`; an empty list selects nothing) and runs through the same selection as the Danger-Zone purge (turns,
runs, invocations, tool calls, plans and steps, facts derived only from those turns, the session once it has no turn
left); `MemorableKnowledge` is not touched. `graphScopeKeysFor(rawScope)` yields both key forms (sanitized and
injective). `purgeChatRecords` deletes the transcripts, then the graph history, on `DELETE
/api/chat/sessions/:id` for a stored web chat (UUID or `id-<base36>-<base36>`; other ids are deleted without purge) and
on routine deletion (`routine:<id>`, without an owner), nowhere else. For a chat the graph purge carries the deleting
person's idaria user id, so only their turns go; without it the graph is left alone. A scope with upper case is purged
only by its injective key and keeps its transcript directory. A graph without the purge, or a failing purge, is logged
and does not undo the deletion. The admin routine delete purges after its commit and answers 204 only once the purge
has settled. A delete that committed without its purge (commit outcome unknown, process ended in between) is finished
by the row: an admin `DELETE` of a routine id without a row disarms it and purges its history before the 404, and an
unknown commit outcome answers 204 with the purge when the row is gone, 500 without a purge while it exists. Accepted:
until such a repeat the history stays, and a channel user's repeat does not purge; irreversible, without a preview (the audit row records the deletion, not a
count); promoted knowledge stays; older turns without the owner's id stay; the match cannot use an index.
*Source: ADR 0323.*
Tested by: `test/routinesAuditStep.test.ts` › delete: answers 204 only once the history purge has settled
Tested by: `test/routineRunner.test.ts` › purges the history after the commit and lets the caller wait for it · a failing purge is logged and leaves the committed delete in place · settles a delete whose effects never ran: purges once the row is gone, never while it exists
Tested by: `test/routinesAuditStep.test.ts` › delete: a commit whose outcome is unknown answers 204 and purges when the row is gone · delete: a commit whose outcome is unknown answers 500 and purges nothing while the row exists · delete: a repeated delete of a routine without a row purges its history and answers 404

## Chat ids

<a id="mem-32"></a>**MEM-32** — A new web chat id must be lower case: `isCanonicalChatSessionId` is the id grammar plus
`id === id.toLowerCase()`; `saveFromClient` throws `NonCanonicalSessionIdError` for a non-lower-case id when no chat with
that id is stored (an unreadable stored file counts as stored), answered `400 non_canonical_id` on `PUT
/api/chat/sessions/:id`; a stored upper-case chat stays readable and writable by its owner, with no data migration.
`chatSessionUse` (turns, steering, agent commands, uploads) treats an unreadable stored chat the same way: it counts as a
legacy chat, so only the resolved legacy owner passes and everyone else gets `404 not_found`, never a 500; the
owner's `/agent` command still confirms (there is no readable pin to release). Accepted: the owner's chat turn can still
fail until the client's next PUT rewrites the document; a new lower-case id can still fold onto a stored upper-case
chat; a lower-case id equal to another surface's sanitized scope shares its graph key unless
`IDARIA_INJECTIVE_SCOPE_KEYS=1`.
*Source: ADR 0330; ADR 0162.*

## Plugin memory labels

<a id="mem-33"></a>**MEM-33** — Inside a turn with discretion state, files of the bounded `memoryStore@1` and of
`ctx.memory` go through `LabelledMemoryStore`, below the path checks and scoping: subject `memory_file`, keyed by the
physical path. A file keeps the labels of the turn that wrote it, whichever side reads it; a write stores the labels
first and is refused when they cannot be stored; a read adds the file's labels to the turn; labels name the turn's agent,
or the plugin where no agent turn runs. Outside a turn, a plugin that is not bundled (catalog origin other than
`bundled`, or none) reading a labelled file is refused (`LabelledMemoryOutsideTurnError`, `memory.labelled_outside_turn`,
naming the plugin, not the path), also on a failed lookup; the check runs after the content is read; a bundled module
reads and the kernel logs each such read and failed lookup (`[discretion] …`). Outside a turn only reads are checked, a
write records no labels, and existing labels stay until the file is deleted. `UNLABELLED_PLUGIN_TREES` = {`pairings`}
bypasses the label layer; a rename between such a tree and any other is refused both ways; a new entry is a kernel
change, never a plugin declaration. `list`, `fileExists`, `directoryExists` stay unlabelled. Without the kernel's label
store a plugin reads and changes no memory file inside a turn with discretion state. Accepted by the owner: a bundled
module or any plugin can carry what it read out through process memory; the owner of `pairings` could store content
there unlabelled; a listing reveals that a labelled file exists and its name.
*Source: ADR 0436.*

## Dataset routes and import

<a id="mem-43"></a>**MEM-43** — `/api/v1/datasets` (`src/routes/datasets.ts`) serves only the session's `idaria_user_id`
(owner and viewer; none → `401 auth.required`); another owner's dataset reads as missing. `POST /`: multipart field
`file`, one file, at most 25 MB (`413 dataset.limit_file_size`), CSV or XLSX/XLSM (else `422 dataset.unsupported_type`),
one dataset per sheet with data rows (empty sheets get none); `201` with `dataset`, `privacyScan`, `truncation` and
`datasets[]` (each with `linkKeys`, and `sheetName` only when several data sheets remain); a coded import failure is `422 dataset.<code>` with `line` when known. `GET /` (`limit` 1–200, `offset`,
else `400 dataset.invalid_query`) answers `{ items, totalMatched }`, `totalMatched` absent only when the graph lacks the
optional `countDatasets` (graph wrappers expose it only when their inner graph has it). `GET /:id`, `GET /:id/rows`
(`limit` 1–200; the owner gets `enc1:` cells decrypted, or an unavailable marker when the cell key is missing or
cannot decrypt the cell), `DELETE /:id` (`204`); unknown, foreign or malformed ids are
`404 dataset.not_found`; a Postgres `22P02` maps to that 404 only on the `/:id` handlers and stays a 5xx elsewhere;
query validation errors are `400 dataset.<code>`; other errors a `{ code, message }` body, never raw database text.
*Source: ADR 0118.*
Tested by: `test/datasetsRoute.test.ts` › 401s without a session · scopes datasets per owner — a different session cannot see or delete them · 404s (not 500) and leaks no database text when the backend reports 22P02 · does NOT turn a 22P02 on the collection endpoints into a 404

<a id="mem-44"></a>**MEM-44** — The upload route and chat CSV/XLSX attachments run the same `importTabularDataset`. CSV:
UTF-8 when valid (BOM dropped), else Windows-1252; the separator is whichever of `,` `;` tab occurs most in the header
line outside quotes (tie → the first of `,` `;` tab); header names are whitespace-collapsed, an empty one becomes `column_<n>`, a repeat gets
`_2`, `_3`, … (skipping names the file already has); a header starting `__k_` is refused (`reserved_column`); at most
50,000 rows (`row_cap`); cells are cut at 4,000 characters and reported in `truncation`; failures are coded
(`csv_empty`, `csv_ragged_rows`, `csv_unreadable`), never thrown. Dates are stored ISO-8601; a digit string with a
leading zero or more than 15 significant digits stays `string`. Only `string` columns are privacy-scanned; `date` columns store the real value. In
a turn, import and `query_dataset` key the owner on `resolvedIdariaUserId`, never the raw channel user id; an
unresolvable uploader gets the file refused without its rows as text.
*Source: ADR 0118; ADR 0098.*
Tested by: `test/agentRuntimeCsvDatasetIdentity.test.ts` › resolves a channel turn (channelIdentity present) to the canonical idariaUserId, NOT the raw channel-native id · refuses the file WITHOUT leaking its rows as plain text when the uploading user cannot be resolved

<a id="mem-45"></a>**MEM-45** — Dataset ids: `normalizeDatasetUuid` (plugin-api) accepts every spelling Postgres takes for a
uuid (case, braces, missing hyphens) and returns the canonical form; tool and Neon backend share it. `query_dataset`'s
`get_schema`/`query_rows`, after the input (1–200 characters) and identity checks, answer a `ds_…` id with
`Error: privacy_shield_dataset_id — …` (pointing to the `v4_*` verbs and `create_xlsx`) and any other non-uuid with the bare JSON `{"error":"not_found_or_not_owned"}`, as for a foreign or missing dataset; no branch
throws, and every other refusal is `Error:` text. The Neon `getDataset`, `queryDatasetRows` and `deleteDataset` return `null`/`false` for a non-uuid
before querying. Queries: `groupBy` without `aggregate` is refused (`group_by_requires_aggregate`); `limit` (default 50; the
tool refuses values outside 1–200 as `Error: invalid query_dataset input`, the graph API clamps them to 1–200) and `offset` page rows, or groups ordered by value (desc, nulls last) then key, with `totalGroups`; a
filter or `groupBy` on a column holding an `enc1:` cell is refused (`encrypted_column`) on both backends.
*Source: ADR 0118; ADR 0098.*
Tested by: `test/queryDatasetTool.test.ts` › never leaks existence of another user's dataset · #1849 — refuses a filter on an encrypted column with a precise error and no ciphertext · still resolves a real dataset by its uuid id
