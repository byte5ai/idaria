# 0436 — Plugin memory files keep the labels of their turn; outside a turn only a bundled module reads a labelled file

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (Marcel Wege), option B of issue #2637; idaria maintainers.
- **Supersedes:** none. Extends [ADR-0019](0019-discretion-as-information-flow-control.md)
  (labels persist into memory) to the plugin paths of
  [ADR-0044](0044-plugins-read-the-graph-through-bounded-services.md) and
  [ADR-0256](0256-memorystore-plugins-change-only-declared-owned-trees.md), and adds one
  name to the bundled-only list of
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md).

## Context and Problem Statement

ADR-0019 says labels "persist transitively into memory". The kernel's own memory paths do
that: a note of the memory tool keeps the labels of the turns that wrote it, and reading it
adds them to the reading turn (spec 2042 §5.11, `LabelledMemoryStore`). The two plugin
paths did not (#2637). A file written through the bounded `memoryStore@1` (ADR-0044,
ADR-0256) or through `ctx.memory` was stored without the labels of its turn, and reading
it added nothing to the reading turn. A plugin could carry what one room's turn had read
into another room's turn through a file.

Putting both paths through the same label layer closes that inside a turn. It leaves one
case open. A plugin also reads its files where no turn runs: a job, a `/p/` route,
`activate`. There is no turn label set there, so a labelled file's labels have nowhere to
go, and whatever the plugin does with the content next is outside the flow rule.

May a plugin read a labelled memory file outside a turn, and which plugin state is not
turn content at all?

## Decision Drivers

- A file never exists, and is never read, without the labels of what went into it
  (ADR-0019, fail closed).
- A plugin is not trusted to keep labelled content inside its scope by itself.
- Bundled modules read their own state at start. `@idaria/fast-path` holds an answer
  cache and learned plans shared by every room.
- A channel's routing state is written in a turn and read back by a webhook. It must keep
  working.
- A plugin can neither read nor replace the label store its own files are labelled with.

## Considered Options

- **A — Fail closed for every plugin.** Outside a turn no plugin reads a labelled file.
- **B — Refuse plugins that are not bundled; bundled modules read, and each read is
  logged.**
- **C — No check outside a turn.** Document that labels apply inside a turn only.

## Decision Outcome

Chosen option: **B** (owner decision 2026-12-08, "Variante B"). A breaks every bundled
module that reads its own state at start. C leaves an uploaded plugin a job as the way
around the labels.

- **Inside a turn with discretion state.** Files of the bounded `memoryStore@1` and of
  `ctx.memory` go through `LabelledMemoryStore`, below the path check of ADR-0044 and
  ADR-0256 and below the scoping of `ctx.memory`. It is the layer the agents' notes use:
  subject `memory_file`, keyed by the physical path. A file keeps the labels of the turn
  that wrote it whichever side wrote or reads it. A write stores the labels first and is
  refused when they cannot be stored. A read adds the file's labels to the turn. The
  stored labels name the turn's agent, or the plugin's id where no agent turn runs.
- **A read outside a turn, plugin not bundled.** The read of a file that keeps labels is
  refused with `LabelledMemoryOutsideTurnError`, a subclass of `MemoryPathError` with
  code `memory.labelled_outside_turn`. The message names the plugin, not the path. A
  failed label lookup refuses too. A file without labels is read as before.
- **A read outside a turn, bundled module.** The module is the kernel's own code. It
  reads the file, and the kernel logs each such read of a labelled file and each failed
  lookup (`[discretion] …`, with the plugin id). `@idaria/fast-path` now loads its
  answer cache and its learned plans in `activate`. Read lazily, both files would label
  the first triage turn after a restart with every room's labels.
- **Who is bundled.** `refusesLabelledReadsOutsideTurn(origin)` refuses every plugin
  whose catalog origin is not `bundled`, including a plugin with no catalog entry.
- **Only reads are checked outside a turn.** A write there records no labels, as in the
  kernel's layer. Labels a file already keeps stay until the file is deleted.
- **Channel state trees keep no labels.** `UNLABELLED_PLUGIN_TREES` holds `pairings`,
  Telegram's tree under the legacy row of ADR-0256: chat bindings, group members,
  speaker history, poll ids. A turn writes a poll id there (the targeted send
  `sendPoll`) and the vote webhook reads it back outside any turn. Labels would only
  grow there and then refuse the channel its own state. Files of such a tree bypass the
  label layer through the bounded `memoryStore@1`. A rename between such a tree and any
  other tree is refused (`MemoryPathError`) in both directions.
- **Listings and existence checks stay unlabelled.** `list`, `fileExists` and
  `directoryExists` answer with paths, not contents, as in the kernel's layer.
- **Without the kernel's label store** (a context built without the `discretion`
  service: tests, migrations) a plugin reads and changes no memory file inside a turn
  with discretion state. Outside such a turn nothing is checked there.
- **`discretion` is bundled-only.** The service joins `BUNDLED_ONLY_SERVICE_NAMES`
  (ADR-0393's list). A plugin that is not bundled can neither resolve the label store
  nor publish or wrap it. Audit 2026-12-08: only `@idaria/orchestrator` consumes it.

### Consequences

- 🟢 **Good:** One label layer for the agents' notes and the plugins' files. A file
  carries the same labels whichever side reads it.
- 🟢 **Good:** A plugin that is not bundled cannot read a labelled memory file around
  the labels in a job, a route or `activate`. The read is checked after the content is
  read: a turn stores a file's labels before its content, so no write between a check and
  a read slips through.
- 🟢 **Good:** The fast path's first triage turn after a restart is not labelled with
  every room's labels.
- 🔴 **Bad (behaviour change):** A plugin that is not bundled and reads, in a job or a
  route, a file a labelled turn wrote is refused. It must read the file inside a turn or
  keep job state in files no labelled turn writes.
- 🔴 **Bad (accepted residual):** A bundled module can carry labelled content out of a
  turn's scope through process memory. The fast path's process-wide answer cache is
  cross-room already. This record does not widen that; the log line is the only trace.
- 🔴 **Bad (accepted residual):** Any plugin, bundled or not, can keep what it read
  inside a turn in its own process memory and use it outside a turn. Labels follow data
  through the kernel's stores and the turn (ADR-0019), not through a plugin's process;
  this record closes the memory-file path only.
- 🔴 **Bad (accepted residual):** The single owner of `pairings` could store turn
  content there unlabelled. Nothing but the tree's purpose stops it.
- 🔴 **Bad (accepted residual):** A listing or an existence check tells a plugin that a
  labelled file exists and what it is called.
- ⚪ **Neutral:** A new channel state tree is a new entry in `UNLABELLED_PLUGIN_TREES`
  and a line in this record's successor; a plugin cannot declare one.

## Pros and Cons of the Options

### A — Fail closed for every plugin

- 🟢 One rule, no trust by origin.
- 🔴 `@idaria/fast-path` could not load its files in `activate`; every bundled module
  that reads its own state at start breaks, or reads lazily and labels a turn with every
  room's labels.

### B — Refuse plugins that are not bundled

- 🟢 An uploaded plugin is held to the labels on every path.
- 🟢 Bundled modules keep working; their reads are visible in the log.
- 🔴 Bundled code is trusted not to leak; a residual the kernel cannot check.

### C — No check outside a turn

- 🟢 No behaviour change for jobs and routes.
- 🔴 A job reads what a turn labelled and hands it on unlabelled; the labels inside a
  turn would be a formality.

## More Information

- Code: `middleware/src/platform/boundedGraphServices.ts` (`labelledPluginMemory`,
  `labelledWithPort`, `refusesLabelledReadsOutsideTurn`,
  `LabelledMemoryOutsideTurnError`, `UNLABELLED_PLUGIN_TREES`, `boundMemoryStore`),
  `middleware/src/platform/pluginContext.ts` (`memoryLabels`),
  `middleware/src/platform/pluginServiceGrants.ts` (`BUNDLED_ONLY_SERVICE_NAMES`),
  `middleware/packages/harness-orchestrator/src/discretion/labelledMemoryStore.ts`,
  `middleware/packages/harness-plugin-fast-path/src/plugin.ts`.
- Tests: `middleware/test/discretion/pluginMemoryLabels.test.ts`.
- ADR check: conforms to ADR-0019 and its amendment
  [ADR-0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md)
  (item 9 holds on the plugin paths too, since they use the same layer); the tree rules
  of ADR-0044 and ADR-0256 are unchanged; ADR-0393's list gains `discretion`.
- Issue #2637; spec 2042 §5.11.
