# 0415 — A plugin tool reads the bound uploads of its turn through a kernel service; the bytes never reach a model

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
- **Replaces:** for attaching a file the person handed over, the separate confirm step of
  [ADR-0005](0005-two-phase-confirmation-for-writes.md)

## Context

A person answers an agent in a 1:1 chat with a photo or PDF of a receipt, and the agent's plugin
should pass exactly that file to the system it connects. A plugin tool got neither bytes nor handle,
and handing storage keys to plugins or the model is what
[ADR-0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) closed. The file is
the person's document: it goes to its system and into no model context, tool result, log or memory.
Uploads stayed without a limit, and a second "are you sure?" per receipt would leave the feature unused.

How does a plugin tool get a file from the chat without widening who reads uploads, when does the
copy end, and when may a tool write it without asking again?

## Considered Options

- **A — A kernel service `turnUploads@1`:** opaque handles, bytes only inside a turn of an agent that
  holds the plugin, bound to conversation and sender, with release and retention.
- **B — The storage key in the tool context:** lost because a key outlives the turn and lets the
  plugin read the store past the binding: the hole ADR-0178 closed.
- **C — `read_attachment` returns the bytes:** lost because they would pass through the model context
  and the transcript, which must never hold them.
- **D — The channel plugin forwards the file:** lost because it couples every channel to every
  integration, and the channel cannot know the record or its owner.

## Decision

Chosen option: **A**, because it fails closed on conversation, sender, open turn, hand-over and
assignment, and no key leaves the kernel.

A plugin that declares `permissions.turn_uploads` reads only what the person its turn answers handed
over in this conversation, with the message the turn answers or in reply to this plugin's message,
after the plugin was assigned to the agent; anything else is `not_found`. Assigning the plugin is the
operator's consent; if the Hub opens to other publishers it becomes an operator grant. Bytes go to
plugin code only. A delivered upload is released; one read and not released ends 14 days after the
first read; `chat_upload_retention_days` (unset by default) bounds every upload. Reads and releases are
audited and purged with the person. Attaching a handed-over file skips the confirm step only in a
private conversation, with exactly one target record found without a model's judgement and owned by
the kernel-stated caller, adding only the file, named afterwards with a take-back. Whether the agent's
own model sees an upload is the agent's upload-ingest setting (ADR 0433).

## Consequences

- 🟢 **Good:** One bounded path; a newly assigned plugin reads nothing older than its assignment.
- 🟢 **Good:** A taken file stays at most 14 days; a receipt is handed over in one step.
- 🔴 **Bad (accepted residual):** By default an upload no plugin read stays without a limit, unless
  the operator sets the retention.
- 🔴 **Bad (accepted residual):** A file read and not released is gone for `read_attachment` after
  14 days too; the person sends it again.
- 🔴 **Bad (accepted residual):** "The bytes go nowhere else" is a rule for plugin code, checked in
  review, not enforced by the kernel.
- 🔴 **Bad (accepted residual):** A person who sends the file first and explains afterwards is asked
  again, unless the operator set `turn_upload_window_minutes`.
- 🔴 **Bad (accepted residual):** A steered model can name a handle, but only pass on a file the same
  person handed over in this exchange.
- 🔴 **Bad (accepted residual):** The ADR-0005 exception writes without a second look; a reply to the
  wrong reminder attaches the wrong file. The take-back remedies it.
- 🔴 **Bad (accepted residual):** Uploads bound before this decision have no recorded sender and are
  not readable; without Postgres the service answers `unavailable`.

## Rules

The rules that implement this decision: [PLG-75](../areas/plugin-platform-io.md#plg-75),
[PLG-76](../areas/plugin-platform-io.md#plg-76), [PLG-77](../areas/plugin-platform-io.md#plg-77),
[PLG-78](../areas/plugin-platform-io.md#plg-78), [PLG-79](../areas/plugin-platform-io.md#plg-79),
[MEM-39](../areas/memory-recall.md#mem-39), [CHN-21](../areas/channels-adapters.md#chn-21),
[WUI-17](../areas/web-ui-plugins.md#wui-17), [WUI-18](../areas/web-ui-plugins.md#wui-18).

## Changes
