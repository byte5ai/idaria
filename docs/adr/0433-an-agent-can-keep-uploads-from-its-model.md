# 0433 — An agent can keep uploads from its model: with upload ingest off, a file reaches the model as a placeholder only

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (question 9: "no image analysis"; gap L12: an image from the chat goes to a vision model
  unmasked)
- **Supersedes:** none. Closes the "Open point" of
  [ADR-0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md).
  For agents with `upload_ingest: off`, and only for them, it refines
  [ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) (the
  human-readable block an adapter may keep in the message is removed),
  [ADR-0310](0310-web-chat-uploads-are-stated-by-the-kernel-route-that-stored-them.md) (the
  route's block and the reader tools it offers) and
  [ADR-0198](0198-transcripts-of-own-uploads-are-prompt-masked-not-interned.md)
  (`transcribe_recording` is not available at all).

## Context and Problem Statement

A file a person sends to an agent reaches the agent's model on several paths, all in the kernel
and the same for every agent:

| Path | What the model gets |
|---|---|
| Ingest of images (`Orchestrator.ingestAttachments`, inline `bytesBase64` in `buildUserContent`) | the image as a vision block, when the turn's model reads images. The Privacy Shield masks text; an image goes as it is |
| Ingest of documents | the extracted text (`[attachment-content: …]`), prompt-masked |
| `read_attachment`, `transcribe_recording` | text of a stored upload, on the model's request ([ADR-0198](0198-transcripts-of-own-uploads-are-prompt-masked-not-interned.md)) |
| The `[attachments-info]` block a channel or the web-chat upload route appends to the message | file name, storage key and a signed URL, as text. The block is part of the user message: it is stored with the turn, replayed as an earlier turn, and read by the fast lane, the verifier and memory extraction |
| Import of tables (`ingestTabularAttachment`) | a CSV or XLSX upload becomes a dataset in the knowledge graph, readable through `query_dataset` |
| The note for a file that was not ingested (`[attachment-not-ingested]`) | the file's label |
| Other kernel tools that read the object store by key or URL (`render_diagram` with a brand asset key, the reader's `readByUrl`) | the content, when the model names the key |
| Two rules of the system prompt | tell the model to read the block and to copy `storage_key` and `signed_url` into memory for brand assets |

ADR-0415 gives a plugin tool the bytes of such a file so that it can pass them to the system
they are meant for (a receipt to the expense), and states that those bytes never reach a model
*through the plugin*. Whether the agent's own model sees the file was left open: "an agent
whose uploads are personal documents meant for another system needs that ingest off". A receipt
shows a place, a time, card digits, sometimes other people and what somebody bought at a
pharmacy. The owner decided that the first agent of this kind does no image analysis.

How is that enforced, for which agents, and what does the model still learn about a file?

## Decision Drivers

- "No model saw the file" must be something the kernel does, not a choice of model ("run it on
  one without vision") that the next routing change or fallback undoes.
- The rule is about the document, not its format: a PDF receipt carries the same content as a
  photo of one.
- Agents that work with files (summarise this document, look at this screenshot) keep doing so.
- The agent must still be able to act on "a file arrived": tell the person, call the plugin
  tool that passes it on.
- Nothing that leads to the content may stay in the model's context: no storage key, no URL.
- [ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) stays
  whole: uploads are bound to their conversation when they arrive.

## Considered Options

- **A — A setting per agent, "upload ingest", default on; off withholds every upload of the
  agent's conversations from every model and leaves a placeholder**
- **B — One instance-wide setting**
- **C — Per agent, images only**; documents are still extracted and prompt-masked
- **D — Analyse images after masking** (OCR, detect, redact, then send)
- **E — No switch; such an agent runs on a model without image input** (the interim rule of
  ADR-0415)

## Decision Outcome

Chosen option: **A**.

### The setting

- A kernel setting of the agent: `upload_ingest`, `on` (default, today's behaviour) or `off`.
  Stored on the agent (`agents.upload_ingest`, core migration; the number comes from the
  coordinator), written through the agent config route with its revision
  ([ADR-0277](0277-agent-config-writes-carry-a-revision-per-resource.md)) and recorded in the
  admin audit trail like the agent's other settings. It is not an archetype setting: the ingest
  is the orchestrator's, for every archetype.
  It is its own config resource (`upload_ingest` in `AGENT_CONFIG_RESOURCES`) with its own
  write route and its own revision, not a field of an existing resource.
- It takes effect with the agent's next turn. A turn decides once, when its message arrives,
  and records the value; everything later in that turn, `turnUploads@1` included, goes by the
  recorded value, so a switch during a turn changes nothing for it. It is part of an exported
  agent template.
- "The agent" is the agent of the turn, as the kernel established it
  ([ADR-0409](0409-a-turns-identity-is-the-kernels.md)). Where a team lead hands a turn to a
  member, `off` holds when either of the two has it. A consulted agent receives a question as
  text and never the file.
- The operator UI shows it on the agent's page as "The agent's model reads files people send"
  with the consequence in words when it is off: the agent cannot summarise, read or describe a
  file; plugins that pass files on keep working.

### What `off` means

For every turn of the agent, on every channel and the web chat
([ADR-0310](0310-web-chat-uploads-are-stated-by-the-kernel-route-that-stored-them.md)), on
every model the turn or one of its helpers runs on, capable of images or not:

1. **No content.** No vision block from an upload, whether the channel stated a stored file or
   sent the bytes inline; no extracted text; no transcription or OCR; no import of a table as
   a dataset (the import is skipped, not only the read); no `[attachment-not-ingested]` note.
   Any kernel path that derives model-readable content from an upload is off for the turn,
   including ones added later.
2. **No reader tools.** `read_attachment` and `transcribe_recording` are not offered and are
   refused at dispatch for every key, in the agent's tool loop, for its helpers, on the CLI
   runtime and through the tool servers. "Every key" is meant: also a recording that is not an
   upload of this conversation; an agent that keeps files from its model does not transcribe.
   Every other kernel tool that reads the object store by key or by URL (`render_diagram` with
   an asset key, `readByUrl`) refuses the key of an upload on such a turn. The refusal is the
   kernel's fixed sentence; it does not say whether the key exists.
3. **A placeholder instead.** For each upload the message carries one line the kernel writes:
   `[file received: #<n>, <media type>, <size>]`, with the media type the channel stated and
   `<n>` counting the files of the message; `size unknown` where the channel stated none. No
   file name (it is the sender's text and often says what the document is), no storage key, no
   URL. A signed URL in the context would hand the file to any tool that fetches URLs.

   The `[attachments-info]` block is not part of the turn at all. The kernel leaves it out
   where it writes it itself (the web-chat upload route) and removes the block a channel
   appended **where the message enters the turn**: before the fast lane, the decision model,
   the verifier, a helper or a runtime (the CLI runtime builds its own prompt) reads the
   message, and before the turn record, the session log, memory or the knowledge graph store
   it. What is stored and replayed as an earlier turn is the message with the placeholder. The
   same removal applies to the earlier turns a channel hands in with a message (`priorTurns`).
   So that "the block" is one thing, the channel SDK exports its builder (today
   `attachmentsInfoBlock` in `chatUploads.ts`, with a copy in the Teams channel); the kernel
   removes exactly that builder's output for the files the adapter stated as structured data
   (ADR-0178). It does not read files out of message text again: a block a person typed is the
   person's text, names no file the kernel bound, and opens nothing, since the reader tools
   are refused. The two rules of the system prompt about the block and about copying
   `storage_key` and `signed_url` into memory are left out for such an agent.
4. **The binding stays.** The upload is still bound to the conversation and its sender at
   arrival (ADR-0178, ADR-0415 conditions 2 and 3). Only the read for the model is skipped, so
   a plugin tool reads the file through `turnUploads@1` exactly as ADR-0415 says, and the
   handles that service returns may appear in tool results as before. The binding is marked
   "withheld from models". Every kernel reader for a model refuses a marked upload, whichever
   agent asks: a second agent in the same room, with ingest on, does not read a file that was
   sent on a turn of an agent with ingest off. An upload that never gets a binding (bytes a
   channel sends inline, a file stated only by URL) yields no content and a placeholder, and
   is not available through `turnUploads@1`, as before.
   The file's **name** still reaches the plugin (`TurnUpload.fileName`): the target system
   needs it. The plugin does not put it into a tool result; that is a rule for plugin code,
   as ADR-0415's rule for the bytes. As a net, not as the rule, the kernel replaces exact
   occurrences of the turn's upload names in that turn's tool results by the file's
   placeholder number.
5. **The model is told.** The turn's instructions say, in the kernel's words, that the agent
   cannot see the content of files and must not describe or guess it. A person who asks "what
   does my file say?" gets that answer.
6. **The turn's record counts it.** The turn record states how many uploads were withheld from
   the model, so "no model saw this file" can be shown for a given turn.

### What it does not cover

| Not covered | Why, and what covers it |
|---|---|
| What the person types | it is the message; the Privacy Shield masks it as before |
| Images in a tool result of an MCP server | not an upload; [ADR-0272](0272-mcp-images-reach-the-model-only-unmasked-and-on-a-capable-wire.md) decides them, unchanged. An agent with ingest off that is given such a server still gets its images under that record's conditions |
| What a plugin does with the bytes it read | ADR-0415: not into a tool result, memory, run context or log; a rule for plugin code |
| Content a channel plugin derives before the kernel sees the message (a caption, a voice note it transcribed itself) | channel adapters state files as files (ADR-0178). A channel that turns a file into message text must know the setting before it builds the message: the kernel states it in the answer with which the adapter resolves the agent of an incoming message, and the channel SDK documents it |
| Text, datasets, blocks and signed URLs of uploads ingested while the setting was `on` | they are in the transcript, in memory and in the knowledge graph, with their purge ([ADR-0186](0186-user-purge-erases-one-person.md)); a signed URL issued then stays valid until it expires. Switching off does not rewrite history |
| The same file sent to another agent | a file somebody sends again, on a turn of an agent with ingest on, is a new upload and is read there. (An upload received with ingest off stays withheld for every agent, see 4.) |
| A workflow that carries a file's name or link in its run context | an agent step's prompt is rendered from the run context an operator's graph filled; this record covers uploads of the agent's own turns |

### It is not a privacy-shield mode

The Privacy Shield decides how personal *text* reaches a model: masked, interned, exempt. An
image has no spans to mask, and a setting "mask uploads" would promise something the shield
cannot do for a photo. This setting is earlier and blunter: the content is never built into a
request, so there is nothing for the shield to classify. Both stay independent: the shield's
posture and organisation lock do not move this setting, and this setting does not change how
the shield treats the rest of the turn.

### A plugin can require it

"No image analysis" was decided for an agent, but the reason sits with the plugin that takes
the files. A plugin may state it in the declaration ADR-0415 introduced:

```yaml
permissions:
  turn_uploads:
    media_types: ["application/pdf", "image/jpeg", "image/png"]
    max_bytes: 10485760
    requires_upload_ingest_off: true
```

With it, `turnUploads@1` answers `list`, `read` and `release` with `model_ingest_on` while the
turn recorded `upload_ingest: on` (the value the turn decided with, not the setting at the
moment of the call), before any other answer such as `not_found`. A file such a turn left
behind is not released by the plugin; it ends with the retention of ADR-0415. The dialog that
assigns the plugin to an agent offers to switch the agent's setting and says why. Without the
property a plugin reads uploads under
either setting. So an agent whose setting is switched back on stops passing files on, instead
of quietly sending receipts to a model as well.

### Consequences

- 🟢 **Good:** for such an agent no model request carries the content of an upload, its name, its
  key or a link to it, whatever model, fallback or helper the turn runs on.
- 🟢 **Good:** the claim of ADR-0415 becomes complete for agents with ingest off: the file goes
  to the system it is meant for and to no model.
- 🟢 **Good:** nothing changes for any existing agent.
- 🔴 **Bad:** such an agent cannot help with a file at all: not check that the photo is
  readable, not see that somebody sent a holiday picture instead of a receipt. The plugin
  judges the file by type, size and signature (ADR-0415); the rest is the target system's.
- 🔴 **Bad:** a person who sends a screenshot to explain a problem is told the agent cannot look
  at it.
- 🔴 **Bad (accepted residual risk):** content a channel plugin derives itself is covered only
  by that plugin reading the setting.
- 🔴 **Bad (accepted residual risk):** a file's name in a plugin's tool result is kept out by a
  rule for plugin code and an exact-match net, not by construction.
- 🔴 **Bad:** such an agent does not transcribe recordings and does not import tables, also not
  ones unrelated to the plugin that takes its files.
- ⚪ **Neutral:** kernel work: the column and config field, the branch in the ingest that keeps
  the binding and skips the read and the table import, the placeholder, removal of
  `[attachments-info]` at the turn's entry (message and `priorTurns`) with the builder moved
  into the channel SDK, the two reader tools and the other readers by key or URL, the
  "withheld" mark on the binding, helpers and CLI runtime, the instruction and the two prompt
  rules, the recorded value and the count on the turn record, the setting in the adapter's
  agent resolution, the name net for tool results, `requires_upload_ingest_off` and the `model_ingest_on` answer
  in `@idaria/plugin-api`, template export. Operator UI: the switch and the assignment
  dialog. Plugin: `integration-pleo` declares the requirement.

## Pros and Cons of the Options

### A — Per agent, all uploads, placeholder

- 🟢 Follows the document, not the format, and holds on every model.
- 🟢 Agents that work with files are untouched.
- 🔴 One more agent setting, and the agent is blind to files.

### B — Instance-wide

- 🟢 One switch, nothing to forget per agent.
- 🔴 An instance has both kinds of agents: the one that passes receipts on and the assistant
  that reads a contract. One switch takes files from all of them or protects none.

### C — Images only

- 🟢 Keeps document reading; text can be prompt-masked.
- 🔴 A receipt as PDF is the same document. Prompt masking replaces what the detector finds;
  what somebody bought and where stays readable, and it is in the transcript afterwards.
- 🔴 A scanned PDF is an image in a document wrapper; the line between the two is not the line
  between harmless and personal.

### D — Analyse after masking

- 🟢 The agent could match a receipt to an expense by amount and merchant.
- 🔴 Needs OCR and redaction of images in the kernel: a new component whose misses are
  disclosures, and the fields worth reading (merchant, amount, date) are the ones that make
  the document personal.
- 🔴 The owner decided against image analysis for this use. A later record may add it as a
  third value of the setting.

### E — A model without image input

- 🟢 No kernel change.
- 🔴 A routing change, a fallback or a helper on another model undoes it, documents are still
  extracted as text, and the storage key and signed URL stay in the context.

## More Information

- Code today: `middleware/packages/harness-orchestrator/src/orchestrator.ts`
  (`ingestAttachments`, `ingestAttachmentsForPass`, `buildUserContent`),
  `attachmentToolAvailability.ts`, `tools/readAttachmentTool.ts`, `recordingTranscript.ts`,
  `cliChatAgent.ts`, `middleware/src/routes/chatUploads.ts` (the `[attachments-info]` block of
  the web chat), the Teams channel's block of the same name.
- [ADR-0333](0333-web-chat-uploads-are-checked-by-content-and-capped-per-account.md): checks of
  web-chat uploads at arrival, unchanged.
- Also read: `harness-plugin-fast-path/src/service.ts` and `fastPathAgent.ts` (the fast lane
  reads the raw user message), `harness-verifier` (`claimExtractor.ts`),
  `harness-diagrams/src/diagramService.ts`, `attachmentReaderFactory.ts`,
  `packages/harness-orchestrator/src/registry/configStore.ts` (`AGENT_CONFIG_RESOURCES`).
- Drift noticed while writing: `render_diagram` reads any key under the upload prefix without
  the conversation binding of ADR-0178. That is independent of this setting and needs its own
  fix.
- Implementation follows with K3 of the plan, in its own pull request; security review before
  merge.
