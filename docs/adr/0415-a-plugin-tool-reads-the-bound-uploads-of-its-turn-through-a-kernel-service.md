# 0415 — A plugin tool reads the bound uploads of its turn through a kernel service; the bytes never reach a model

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (gaps L3 and L13: a file from the chat cannot reach a plugin tool; chat uploads have no
  retention)
- **Supersedes:** none. Refines
  [ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) (who reads
  a bound upload) and sits beside
  [ADR-0222](0222-channels-read-outgoing-attachment-bytes-in-process.md) (the outgoing
  direction). Interprets
  [ADR-0005](0005-two-phase-confirmation-for-writes.md) for one kind of write.

## Context and Problem Statement

A person answers an agent in a 1:1 chat with a file: a photo or a PDF of a receipt. The agent's
plugin should pass exactly that file on to the system it connects (attach the receipt to the
expense).

Today the bytes of an upload have two readers, both in the kernel: the orchestrator's ingest and
the `read_attachment` tool, which gives the model the *text* of a file. A plugin tool gets
neither the bytes nor a handle; Conductor steps carry no files. A plugin could resolve the
object store service itself, but it has no storage key, and handing storage keys to plugins or
to the model is what ADR-0178 closed.

Uploads also stay in the instance's object store without a limit.

How does a plugin tool get the bytes of a file from the chat without widening who can read
uploads, when does the instance's copy end, and when may a tool write a handed-over file to a
system of record without asking again?

## Decision Drivers

- ADR-0178's rule stays whole: an upload is readable only in the conversation it arrived in,
  and storage keys come from channel adapters only.
- The file is the person's document (a receipt names places, people, card digits). It goes to
  the system it is meant for and nowhere else: not into a model context, a tool result, a run
  context, a log or a memory.
- A model must not be able to steer which bytes go where beyond choosing among the uploads the
  sender made in this conversation.
- In a group conversation one member's turn must not hand another member's file to an outside
  system.
- The instance should not become the archive of every file ever sent to a bot.
- ADR-0005: no write to a system of record without a person seeing what changes. For a
  hand-over of one file the person already did the act; a second "are you sure?" for every
  receipt would make the feature unused.

## Considered Options

- **A — A kernel service `turnUploads@1`**: opaque handles, bytes only inside a turn of an
  agent that holds the plugin, bound to conversation and sender, release and retention
- **B — Give plugin tools the storage key** (in `NativeToolCallContext`) and let them read the
  `tigrisStore` service
- **C — Extend `read_attachment` to return bytes** (base64) so the model passes them to the
  plugin's tool
- **D — The channel plugin forwards the file to the integration plugin directly**

## Decision Outcome

Chosen option: **A**.

### The service

The kernel publishes `turnUploads@1` (`@idaria/plugin-api`, `turnUploads.ts`) as a facade bound
to the calling plugin ([ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)):
`list()`, `read(uploadId)`, `release(uploadId, reason)`.

**What is readable.** An upload is readable by a call when all of these hold; otherwise it is
`not_found`, with no hint which condition failed (the same silence as ADR-0178):

1. The call runs inside a turn, and the turn's agent holds the calling plugin
   ([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)). Outside a turn (a job, a
   Conductor action, a route) nothing is readable.
2. The upload was stated by a channel adapter and is bound to the conversation of that turn
   (ADR-0178, `attachment_bindings`).
3. The upload was sent by the person the turn answers. The binding records the sender's
   conversation principal ([ADR-0032](0032-tool-caller-principal-is-the-conversation-form.md))
   when it is written; the kernel compares it with the turn's identity as the kernel holds it
   ([ADR-0409](0409-a-turns-identity-is-the-kernels.md)). A binding without a recorded sender
   (written before this record) is not readable through this service.
4. The upload is neither released nor past its retention (below).

**Handles, not keys.** A plugin sees `TurnUpload`: an opaque `uploadId`, file name (no path),
media type, size, upload time, `inCurrentTurn`, and the `replyToMessageId` of the message it
came with. No storage key, no URL. The handle is useless outside this conversation and for
another sender, so it may appear in a tool result and a model may name it back.

**Declared.** A plugin asks with `permissions.turn_uploads` in `manifest.yaml`:
`{ media_types: [<type>, …], max_bytes: <n> }`. The install step and the plugin's manifest
panel show it. There is no separate operator grant: the reach is already bounded by "an agent
the operator gave this plugin, in a conversation with that agent, the sender's own files". A
version that newly declares it, or widens `media_types`, needs the update confirmation (reason
`adds_turn_uploads`), so the reach never grows unseen. A read of a type the manifest does not
declare is `media_type_not_declared`.

**Checked bytes.** `read` returns the bytes, the upload and their SHA-256. The kernel caps the
size at the manifest's `max_bytes` and at 25 MiB (`too_large`) and compares the leading bytes
with the stated type for the types it knows a signature for (PDF, JPEG, PNG, GIF, HEIC);
a contradiction is `media_type_mismatch`. The kernel does not scan content.

### The bytes never reach a model

- The service is the only way a plugin gets the bytes, and it hands them to plugin code, not to
  the tool loop.
- A plugin that reads an upload uses the bytes for its outbound call and for nothing else. They
  are not returned in a tool result (not as base64, not as extracted text), not written to
  `ctx.memory`, the knowledge graph, a Conductor run context or a log. An upload URL of the
  target system is treated the same way. The plugin names the file by its SHA-256, name and
  size.
- This is a rule for plugin code, checked in review (the plugin boilerplate checklist names
  it); the kernel cannot see what a plugin does with a buffer in its own process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).
- Whether the *agent's own model* sees an upload (the orchestrator's ingest, vision input) is a
  different path and not decided here; see "Open point".

### Release and retention

- **Release.** `release(uploadId, 'delivered' | 'discarded')` makes the upload unreadable for
  every reader at once (the binding is marked released) and deletes the object
  (`TigrisStore.delete`). A store without `delete` keeps the object for its own lifecycle rule;
  the binding is released all the same, so nothing in the instance reads it again. A plugin
  releases an upload once the file reached its system. Only an upload the same call could read
  can be released.
- **Retention of what a plugin read.** An upload a plugin read through this service and did not
  release ends 14 days after that first read: a kernel sweep releases it the same way. The
  plugin took the file to pass it on; a copy the hand-over did not consume (the outside call
  failed, the person never said which record) must not stay for good.
- **Retention of every other upload is the operator's setting.** `chat_upload_retention_days`
  (1–365) ends every bound upload that many days after it was bound; after that
  `read_attachment` no longer finds the file either. It is **unset by default**, which keeps
  today's behaviour: an upload nobody released stays. Whether an instance shortens that is its
  operator's decision, not this record's. When the setting is shorter than 14 days it also
  bounds what a plugin read.
- What a turn learned from a file (the text in the transcript) is not touched by either rule;
  that is memory, with its own purge.
- **Audit.** A read through this service and a release each write an audit row: plugin, agent,
  conversation, sender, upload id, SHA-256, size, media type, and for a release the reason. No
  file name beyond its extension, no bytes.

### A handed-over file is its own confirmation (reading of ADR-0005)

Attaching a file to a record in an outside system is a write. It needs no second confirmation
when **all** of these hold; otherwise the tool does not write and returns the choice to the
person:

1. The file is an upload the sender made in a private conversation with the agent, read through
   this service in a turn of that sender.
2. The target is exactly one record, and it was determined without a model's judgement: the
   upload's message replies (`replyToMessageId`) to a message of the agent that named exactly
   one open record of the sender; or the sender has exactly one open record; or the sender
   picked the record in an explicit choice (a numbered question or a choice card), in which case
   that answer is the confirmation.
3. The tool verified from the kernel-stated caller that the record belongs to the sender. A
   model-stated owner, record id or "confirmed" flag counts for nothing.
4. The write only adds the file. It changes or removes nothing else on the record.
5. The agent says afterwards what it did, naming the record so the person recognises it
   (merchant, date, amount), and the person can take it back by a tool that removes exactly that
   attachment.

With several open records and no reply binding the tool asks. A file in a group conversation is
never written on this ground.

ADR-0005 stays as it is for every other write: this reading covers the hand-over of one file by
the person it belongs to and nothing else.

### Tool calls learn the reply

`NativeToolCallContext.replyToMessageId` (plugin-api 1.122.0) carries the platform id of the
message the turn's message replies to, the same value as `TurnOrigin.replyToMessageId`. With
`OperatorDirectSendOutcome.messageId`
([ADR-0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md))
a plugin binds an answer to the reminder it sent.

### Open point

Whether an agent's model is shown an uploaded image (vision) or the extracted text of an upload
is decided by the orchestrator's ingest, per turn, for every agent alike. An agent whose
uploads are personal documents meant for another system needs that ingest off. That switch is
an agent setting and gets its own record with its implementation; until it exists, such an
agent must run on a model without image input, and its plugin must not rely on this record for
"no model saw the file". For the first user of this service the owner decided "no image
analysis" (2026-12-08); the switch that enforces it per agent comes with the implementation of
this record.

### Consequences

- 🟢 **Good:** A file from the chat reaches the system it is meant for through one bounded path,
  and nothing new can read uploads: the conversation binding is unchanged and the sender check
  is added.
- 🟢 **Good:** A file a plugin took stays in the instance until it is delivered, and for 14 days
  at most; an operator can bound every other upload with one setting.
- 🟢 **Good:** The person hands over a receipt in one step when the target is unambiguous.
- 🔴 **Bad:** By default an upload no plugin read still stays without a limit, as today. The
  instance stops being an archive only where the operator sets `chat_upload_retention_days`.
- 🔴 **Bad:** A file a plugin read and did not release is gone for `read_attachment` after 14
  days too; the person sends it again.
- 🔴 **Bad (accepted residual risk):** "the bytes go nowhere else" is a rule for plugin code in
  the kernel's process, not something the kernel enforces.
- 🔴 **Bad (accepted residual risk):** the reading of ADR-0005 allows a write without a second
  look. A person who replies to the wrong reminder attaches the wrong file; the confirmation
  message and the take-back are the remedy.
- 🔴 **Bad:** Uploads bound before this record have no recorded sender and are not readable
  through the service.
- ⚪ **Neutral:** `attachment_bindings` gains the sender, the released mark, the bound time and
  the first plugin read (a core migration); the kernel gains a sweep. Without Postgres the service answers
  `unavailable`: an in-memory binding does not survive a restart and carries no retention.
- ⚪ **Neutral:** Channel adapters must state uploads as `storedAttachments` (ADR-0178) and the
  reply id; an upload a channel could not fetch never becomes a `TurnUpload`.

## Pros and Cons of the Options

### A — `turnUploads@1`

- 🟢 Fails closed on conversation, sender, turn and declaration; no key leaves the kernel.
- 🔴 A new service, a migration and a sweep.

### B — Storage key in the tool context

- 🟢 Smallest change.
- 🔴 A key is a string that outlives the turn; the plugin would read the store directly, past
  the binding and the audience floor. This is the hole ADR-0178 closed.

### C — `read_attachment` returns bytes

- 🟢 No new service.
- 🔴 The bytes pass through the model context and the transcript, which is the one place they
  must not be; a 3 MB photo as base64 also does not fit a tool result.

### D — Channel plugin forwards the file

- 🟢 No kernel change.
- 🔴 Couples every channel to every integration, and the channel cannot know which record the
  file belongs to or whether the sender owns it.

## More Information

- [ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md),
  [ADR-0222](0222-channels-read-outgoing-attachment-bytes-in-process.md),
  [ADR-0005](0005-two-phase-confirmation-for-writes.md),
  [ADR-0032](0032-tool-caller-principal-is-the-conversation-form.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
  [ADR-0186](0186-user-purge-erases-one-person.md).
- Contract: `middleware/packages/plugin-api/src/turnUploads.ts`,
  `NativeToolCallContext.replyToMessageId` in `pluginContext.ts` (plugin-api 1.122.0). The
  implementation follows in its own change; until then no kernel publishes the service and
  `replyToMessageId` is absent.
- Existing code the implementation builds on:
  `middleware/packages/harness-orchestrator/src/attachmentBinding.ts`,
  `attachmentReaderFactory.ts`, `tools/readAttachmentTool.ts`.
