# 0178 — Stored attachments come only from channel adapters or the web chat's own upload route, and are bound to their conversation at upload

- **Date:** 2026-11-26
- **Deciders:** idaria maintainers (wave 5, W00 security fast track; #1960, #1962); web-chat
  uploads by owner decision of 2026-11-27 (#2336)
- **Replaces:** keys parsed from an `[attachments-info]` block in the message text, and binding a
  key to the first room that reads it (#575)

## Context

Uploads live in the object store under a storage key, without ownership
([ADR-0115](0115-binary-objects-in-an-optional-s3-compatible-store.md)). Auto-ingest took keys
from a text block anyone could type, and the first room to read a key owned it, including a chat
that learned a never-read report's key from a download link. `read_attachment` is exempt from Privacy Shield interning on the premise "this is the user's own upload". A file must
never reach a conversation it was not uploaded to
([ADR-0016](0016-least-privilege-and-the-agent-envelope.md),
[ADR-0019](0019-discretion-as-information-flow-control.md)). The web chat's browser uploads a
file before sending the message.

Where may a storage key come from, and when does a conversation own it?

## Considered Options

- **A — Structured adapter field, bind at upload, read only keys bound to this conversation.**
- **B — Keep the text block, check a key prefix per channel:** lost: any user of the owning channel
  can still name its keys.
- **C — Also bind generated Office and Diagrams files so `read_attachment` reads them:** lost
  because they carry rows resolved from masked datasets; reading them back intern-exempt puts those
  rows to the model in clear.
- For the web chat:
  - **A1 — A kernel upload route that binds at upload;** a turn may name only this chat's bound
    keys.
  - **A2 — Upload inside the turn request:** lost because a large file delays the streamed
    answer, is re-sent on retry and gives no per-file feedback.
  - **A3 — A separate upload registry:** lost: the binding and the generated-files ledger already
    hold what the check needs.

## Decision

Chosen option: **A**, with **A1** for the web chat, because only the party that saw the upload
decides ownership.

A channel adapter states each stored upload as structured `storedAttachments`; the kernel ingests
keys from nothing else. Each stated key is bound to the turn's conversation before it is read; the
first binding wins and a read never binds. Any other key reads as "not found". Generated Office
and Diagrams files are never bound and reach people only as download links. The binding is always on, whatever the audience-floor setting. HTTP routes never state keys
from a request, except the web chat: it binds each file at `POST /api/chat/uploads`, refuses a turn
naming a key not bound to that chat, and states name and type itself. A web upload then takes the
channels' ingest path and is deleted with its chat or person. `read_attachment` stays exempt
from interning, so its result reaches the model in clear; the binding is what makes "the user's own
upload in this conversation" hold.

## Consequences

- 🟢 **Good:** A typed block, a copied link or a foreign key reads nothing.
- 🔴 **Bad (accepted residual):** A channel plugin writing only the text block gets no auto-ingest.
- 🔴 **Bad (accepted residual):** The model cannot re-read an Office file it produced.
- 🔴 **Bad (accepted residual):** HTTP callers on the shared scope, with a debug scope or without a
  chat read or attach no upload.
- 🔴 **Bad (accepted residual):** Without Postgres, bindings and ledger rows are lost on restart:
  earlier uploads become unreadable and are not deleted with their chat; the bucket lifecycle rule
  is the backstop.
- 🔴 **Bad (accepted residual):** The binding is per conversation, not per person: group members
  read the group's uploads.
- 🔴 **Bad (accepted residual):** On the web, the attachment tools come only with the turn that
  carries the file; re-reading it later needs it attached again.
- 🔴 **Bad (accepted residual):** A chat id not yet stored may be used by any account.
- 🔴 **Bad (accepted residual):** No upload rate limit beyond the session gate and the per-chat and
  per-account caps (ADR 0333).

## Rules

The rules that implement this decision: [CHN-21](../areas/channels-adapters.md#chn-21),
[CHN-22](../areas/channels-adapters.md#chn-22), [MEM-24](../areas/memory-purge.md#mem-24),
[PRV-20](../areas/privacy-attachments.md#prv-20), [TLS-5](../areas/builtin-tools.md#tls-5),
[TLS-6](../areas/builtin-tools.md#tls-6), [WUI-25](../areas/web-ui-chat.md#wui-25).

## Changes
