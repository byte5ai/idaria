### Added — `turnUploads@1`: a plugin tool reads the bound uploads of its turn (ADR-0415) (2026-12-08)

The kernel now publishes the service the contract of #2567 describes. A plugin that declares
`permissions.turn_uploads` (`media_types`, `max_bytes` up to 25 MiB) reads, inside an open
agent turn that answers a person in a channel and whose agent holds the plugin, the bytes of
that person's uploads in that conversation: the ones of the current message, or ones sent in
answer to a message the plugin delivered through the agent (`operatorDirectSend@1`, same channel
conversation), or within the operator's window. Never an upload from before the plugin's
assignment, a released one or one past a retention; everything else is `not_found`, decided
before size and type. The reach comes from the kernel's record of the turn
(`AgentTurnIdentity.uploadTurn`), never from the plugin-visible scope. Reads and releases write
an audit row (`turn_upload_audit`, no file name); the hourly sweep releases plugin-read uploads
14 days after the first read and, when the operator sets `chat_upload_retention_days`
(`platform_settings`, 1–365, unset by default), every bound upload after that many days. The
window is `turn_upload_window_minutes` (0–1440, default 0). Released uploads are unreadable for
`read_attachment` too, at once (the binding store applies both retentions on every read, not
only the sweep). The user purge counts and deletes a person's bindings and audit rows
(`turnUploadCount` / `turnUploadsDeleted`). A version that newly declares `turn_uploads` or
widens it needs the update confirmation (`adds_turn_uploads`). Upload facts are recorded only for
a turn the kernel attested for its room and channel user: the dispatcher's, or one a channel
plugin states for its own channel through `chatAgent@1`; any other plugin's turn runs with the
attestation cleared. `NativeToolCallContext.replyToMessageId`
is now filled. Migration `0148_turn_uploads` adds the upload facts to
`attachment_scope_bindings` and creates `turn_upload_audit`. No new ENV variable.

### Changed — brand assets and URL reads follow the conversation binding (ADR-0178) (2026-12-08)

`render_diagram` (`@idaria/diagrams` 0.2.7) reads a brand-asset key only when the kernel's
`attachmentKeyCheck` confirms it as an upload of the current conversation (the room the kernel
recorded for the open turn); without the kernel check it reads none. A logo kept in
`/memories/_brand/` therefore renders only in the chat it was uploaded in; elsewhere the tool asks
for the logo to be sent there (prompt rule 13 says so). The attachment reader's `readByUrl` no longer fetches URLs of the
instance's own object store or non-HTTP URLs, so a signed link copied from another chat reads
nothing past the binding.
