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

### Fixed — security review of `turnUploads@1` (ADR-0415) (2026-12-08)

A failed object delete after a release no longer leaves the file in the store for good: migration
`0148_turn_uploads` adds `object_deleted_at`, and the hourly sweep deletes the objects of released
bindings again until it is set. `release` and `list` reach only uploads of a type the plugin
declared within its size limit. `readByUrl` follows redirects by hand and refuses a hop into the
own object store or to an internal host. A channel plugin attests a turn through `chatAgent@1` only
when the scope names its own channel. The two upload settings are cached for a minute; the
14-day read retention comes from one constant in TypeScript and SQL. HEIC photos whose `ftyp` box
names the generic brand `mif1` with `heic` as compatible brand are recognised as HEIC. The
attestation of a person turn lives in a module-private store (not under a global `Symbol.for`
key a plugin could enter), and the reach query takes the live agent's id from the kernel's
registry instead of reading `agents`.
