# 0433 — An agent can keep uploads from its model: with upload ingest off, a file reaches the model as a placeholder only

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (question 9: "no image analysis"; gap L12: an image from the chat goes to a vision model
  unmasked)
- **Supersedes:** none. Closes the "Open point" of
  [ADR-0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md).

## Context and Problem Statement

A file a person sends to an agent reaches the agent's model on several paths, all in the kernel
and the same for every agent:

| Path | What the model gets |
|---|---|
| Ingest of images (`Orchestrator.ingestAttachments`, inline `bytesBase64` in `buildUserContent`) | the image as a vision block, when the turn's model reads images. The Privacy Shield masks text; an image goes as it is |
| Ingest of documents | the extracted text (`[attachment-content: …]`), prompt-masked |
| `read_attachment`, `transcribe_recording` | text of a stored upload, on the model's request ([ADR-0198](0198-transcripts-of-own-uploads-are-prompt-masked-not-interned.md)) |
| The `[attachments-info]` block a channel or the web-chat upload route appends to the message | file name, storage key and a signed URL, as text |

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
- It takes effect with the agent's next turn. It is part of an exported agent template.
- The operator UI shows it on the agent's page as "The agent's model reads files people send"
  with the consequence in words when it is off: the agent cannot summarise, read or describe a
  file; plugins that pass files on keep working.

### What `off` means

For every turn of the agent, on every channel and the web chat
([ADR-0310](0310-web-chat-uploads-are-stated-by-the-kernel-route-that-stored-them.md)), on
every model the turn or one of its helpers runs on, capable of images or not:

1. **No content.** No vision block from an upload, whether the channel stated a stored file or
   sent the bytes inline; no extracted text; no transcription or OCR. Any kernel path that
   derives model-readable content from an upload is off for the turn, including ones added
   later.
2. **No reader tools.** `read_attachment` and `transcribe_recording` are not offered and are
   refused at dispatch for every key, in the agent's tool loop, for its helpers, on the CLI
   runtime and through the tool servers. The refusal is the kernel's fixed sentence; it does not
   say whether the key exists.
3. **A placeholder instead.** For each upload the message carries one line the kernel writes:
   `[file received: #<n>, <media type>, <size>]`, with the media type the channel stated and
   `<n>` counting the files of the message. No file name (it is the sender's text and often
   says what the document is), no storage key, no URL. The `[attachments-info]` block is not
   part of the message the model gets: the kernel leaves it out where it writes it itself (the
   web-chat upload route) and removes the block a channel appended, by the one format the
   channel SDK defines. A signed URL in the context would hand the file to any tool that
   fetches URLs.
4. **The binding stays.** The upload is still bound to the conversation and its sender at
   arrival (ADR-0178, ADR-0415 conditions 2 and 3). Only the read for the model is skipped, so
   a plugin tool reads the file through `turnUploads@1` exactly as ADR-0415 says, and the
   handles that service returns may appear in tool results as before.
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
| Content a channel plugin derives before the kernel sees the message (a caption, a voice note it transcribed itself) | channel adapters state files as files (ADR-0178). A channel that turns a file into message text must read the setting, which the kernel puts on the turn it hands the adapter's message to; the channel SDK documents it |
| Text of uploads ingested while the setting was `on` | it is in the transcript and in memory, with their purge ([ADR-0186](0186-user-purge-erases-one-person.md)). Switching off does not rewrite history |
| Another agent | the setting belongs to the agent whose conversation the file was sent to. An agent with ingest on that receives the same file in its own conversation reads it |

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
turn's agent has `upload_ingest: on`, and the dialog that assigns the plugin to an agent offers
to switch the agent's setting and says why. Without the property a plugin reads uploads under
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
- ⚪ **Neutral:** kernel work: the column and config field, the branch in the ingest that keeps
  the binding and skips the read, the placeholder, removal of `[attachments-info]`, the two
  reader tools, helpers and CLI runtime, the instruction, the count on the turn record, the
  setting on the adapter's turn, `requires_upload_ingest_off` and the `model_ingest_on` answer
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
- Implementation follows with K3 of the plan, in its own pull request; security review before
  merge.
