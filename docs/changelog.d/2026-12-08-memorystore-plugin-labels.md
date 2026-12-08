### Fixed — plugin memory files keep the turn's discretion labels (#2637) (2026-12-08)

A plugin that wrote through `memoryStore@1` or `ctx.memory` stored the file without the
discretion labels of the turn it ran in, and reading it added nothing to the reading turn,
while the kernel's own memory notes, processes, memorables and trigger seeds carry them
(spec 2042 §5.11, ADR-0019). Both plugin paths now go through the same `LabelledMemoryStore`
layer as the agents' notes (subject `memory_file`, keyed by the physical path), below the
path check of ADR-0044/ADR-0256: a write in a turn with discretion state keeps the turn's
labels, naming the turn's agent (the plugin where no agent turn runs); a read adds the
file's labels to the turn, so a note written in one room is not answered into a room that
may not know it. Refused paths record nothing; the tree owner records stay unlabelled.
Without the kernel's `discretion` service a plugin reads and changes no memory file inside
a turn with discretion state (fail closed).

**Behaviour change for plugins (ADR 0436):** outside a turn (jobs, `/p/` routes,
`activate`) a plugin that is not bundled is refused a file that keeps labels
(`LabelledMemoryOutsideTurnError`, a `MemoryPathError`, code `memory.labelled_outside_turn`);
a bundled module reads it and the read is logged. The channel state tree `pairings`
(Telegram) keeps no labels, and no file moves between it and a labelled tree. `discretion`
is now bundled-only (`BUNDLED_ONLY_SERVICE_NAMES`): no other plugin reads or replaces the
label store. `@idaria/fast-path` loads its answer cache and learned plans in `activate`, so
the first triage turn after a restart does not take the labels of every room. Listings and
existence checks stay unlabelled, as in the kernel's layer. No migration, no new
environment variable, no plugin-api change.
