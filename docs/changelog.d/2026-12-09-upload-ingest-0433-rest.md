### Fixed — ADR 0433: uploads stay from the model also outside an agent's chat turns (2026-12-09)

The rest of part 3a of ADR 0433. An agent with `upload_ingest: off` now keeps the files people
send from every model also where its work does not pass its chat agent, and the kernel's nets
around it are in place:

- **Public MCP endpoint:** a call runs under the bound agent's decision (an agent that exposes
  no decision runs as `off`, also for routines and channel routing), so `transcribe_recording`
  and every kernel reader of uploads refuse there as in the agent's turns.
- **Routines:** a routine's direct `runTurn` decides like the chat agent: the instruction, the
  upload rules of the prompt cut, readers refuse.
- **Name net:** the names of a turn's withheld files (whole words, any case, also JSON-escaped,
  URL-encoded and NFC/NFD) become `[file #n]`, names of earlier files `turnUploads@1` handed a
  plugin on the turn become `[file]`, in that turn's tool results and in the readable text of a thrown tool error
  (in-process loop, helpers, CLI loopback, public MCP).
- **`render_diagram`:** the brand-asset key check refuses on such a turn, also a key bound to
  the room before the setting was switched off; the diagram renders without the logo instead of
  asking for a new upload.
- **Channel adapters:** `ChannelResolveResult.uploadIngest()` in `@idaria/channel-sdk` 0.3.33 states the
  routed agent's setting (read when called, `off` on a failing read); a channel that derives text
  from a file asks it first.
- **Template export:** `upload_ingest: off` travels in an exported agent template and in the
  template prefill (a missing value exports as `off`, as a turn reads it); `on` is left out.
- **Block:** an `off` turn cuts every `[attachments-info]` block, not only the last; the builder
  keeps a file name with a line break on one line.
- **Verifier:** the correction hint points at the placeholder lines instead of the
  `[attachments-info]` block, and the replay detector reads a placeholder as a file that came in.

Open: the channel-teams copy of the block builder, the Builder (operator UI) and workforce plans
applying a template's `upload_ingest`.
