# Web UI — rules (the web chat: background streams, the browser chat cache)

<!-- Part 2 of the web-ui spec; see web-ui.md for the parts. UI paths are relative to the idaria-admin root at the
pinned commit, kernel paths to `kernel/`. -->

**Code:** idaria-admin `src/lib/core/{stream-store.tsx,chat-sessions.ts,chat-cache-key.ts}`,
`src/features/workbench/`, `src/components/shell/session-provider.tsx`; kernel `kernel/src/routes/chatSessions.ts`
**Decisions:** [ADR-0484](../adr/0484-a-person-can-stop-a-web-chat-turn-and-it-keeps-its-partial-answer.md) stopping a web chat turn

## Background streams

<a id="wui-8"></a>**WUI-8** — Background-stream state never reaches the user through toasts or floating notifications;
it shows on the session's own chat tab as a marker, and errors render inline in the turn. The stream store keeps at
most 12 records (active plus recently ended); over capacity the oldest ended records go first, and an ended record is
collected 5 minutes after it ends, so a marker is still there when the user comes back. A polite live region on the tab
strip announces when a background stream ends (`done` or `error`), including records that had already ended when
the strip mounted; it does not announce a running stream. Every
transition that changes the active session (select, create, close) runs the dismissal rule: close drops the session's
record; the unread marker clears on select only, and select forgets only a `done` record (`error`, `aborted` and
running records stay, because the recovery banner and the inline error read them and a running record drives the stop
button and the composer lock), so a background error re-flags its tab after a view-and-leave. The marker states
differ without colour: running shows the agent dot, done the word "ready", error a danger dot with a title and
screen-reader text; an `aborted` record shows no marker. Accepted by the maintainers: background-stream state is
visible only on the chat page (the floating chat bubble shows only the active session's running state); stopping a
background stream takes an extra click (open the tab, then stop).
*Source: ADR 0006.*

<a id="wui-38"></a>**WUI-38** — Stop asks the kernel to stop the turn (`POST /bot-api/chat/stop`,
[CHN-46](channels-turns.md#chn-46)) and keeps reading the stream: the `done` marked `stopped` keeps the text written so
far, with a note that the person stopped it and that an action already running may still have finished, and offers
no resize. Only when the kernel does not answer `stopped` (an older kernel, another instance, the turn did not end in
time, a network error), or the stream has not ended 5 s after a confirmed stop, does the browser close its connection
as before ("Aborted."; the turn may run on); that late close reaches only the stopped turn's stream, never a later one. Reset closes the
stream; the kernel's reset stops the turn.
*Source: ADR 0484.*

## The browser chat cache

<a id="wui-9"></a>**WUI-9** — The browser chat cache belongs to one installation and one account. The UI stores chats
under `idaria-chat-sessions:<instanceId>:<accountId>` and the active tab under
`idaria-chat-active-id:<instanceId>:<accountId>`, where `accountId` is the session `sub` (the value `/auth/me` returns
as `user.id`; for a local account its e-mail address). It reads the cache only after the list answer named
installation and account; without it (server unreachable or failing, or a kernel that names neither) it shows and
writes no cache. Once an installation is confirmed, other installations' caches in this browser are removed; once
`/auth/me` names the account, other accounts' caches are removed, and signing out removes every chat cache. Every chat
`PUT` carries `X-Idaria-Instance: <instanceId>`; the UI reloads the page when a successful `PUT` names another account
or the kernel answers `409 instance_mismatch`, at most once a minute per tab. The kernel half is
[CHN-26](channels-turns.md#chn-26).
*Source: ADR 0397.*

<a id="wui-10"></a>**WUI-10** — A cached chat records `ackedBy` (the installation that stored it, from the `PUT` answer
or because it was read from the server). On load, a chat only the browser has is pushed only if never acknowledged; an
acknowledged chat the server no longer lists is read once more: `404` drops it from the cache without a push, any
other outcome keeps the local copy unpushed. The reconcile's `PUT`s start only after its result is committed; chats
both sides have keep the catch-up rules of #1071. On the first load after the upgrade the unkeyed cache
(`odoo-bot-chat-sessions`) is taken over only for chat ids the server lists for this account, marked acknowledged; the
rest is dropped without a push, and `odoo-bot-chat-sessions`, `odoo-bot-chat-active-id` and `odoo-bot-scope` are
removed. No import of chats into another installation is offered, and there is no administrator tool for it; chats that
already crossed over are deleted by their owner. Accepted by the owner: restoring an older backup drops from each
browser's cache the chats created after that backup, without pushing them back; never-acknowledged chats in the old
unkeyed cache, or cached for another installation when the browser switches, are lost once; without a list answer the
chat page shows no cached chats.
*Source: ADR 0397.*

## Chat surfaces

<a id="wui-24"></a>**WUI-24** — On `503 agent_unavailable` with `reason: agent_deleted` the web chat shows its recovery
notice with a body for this reason; "Re-bind" drops the pin on the server (`POST /api/chat/sessions/:id/re-snapshot`)
and locally and resets the picked agent, "Delete" deletes the chat. A consulted agent's contribution shows as that
agent's own message ([AGT-64](agent-model-consultation.md#agt-64)). The kernel keeps a turn's model and its suggestion
cards (`model`, `nudges` without the card action) in the chat document, so every device shows them; hiding a card stays
per browser. It stores a chat title as well-formed text: each lone surrogate becomes U+FFFD. The web chat keeps one `EventSource` for the active
chat (`GET /api/chat/sessions/:id/events`); a delivery signal re-reads `GET /api/chat/sessions/:id` and folds the
delivery in additively, skipped while a turn streams in that chat (the delivery appears with the next re-read); the
60-second poll and the focus and visibility re-reads stay as fallback. Notices the client renders itself (for example
the degraded-turn warning) follow the UI language. The UI mirrors the browser's IANA zone into the non-secret `idaria-tz`
cookie, and the `/bot-api` proxy forwards it ([TRN-28](turn-pipeline-origin.md#trn-28)). A diagram image or file chip
whose signed link is expired at render or fails to load asks the kernel once
(`POST /api/v1/files/renew`, [TLS-4](builtin-tools.md#tls-4)) and swaps in the fresh URL; a refusal shows a localized
notice (too old, no longer available, download path not granted with the hint that an admin grants it on the plugin's
page, failed). Every click on Download asks the same route first: `file_link.not_granted` closes the opened tab and
shows that notice instead of the raw 404; any other refusal of a still-valid link opens the link as it is. The chat's
Connect card starts an MCP OAuth flow from the user's own session (`POST /api/v1/admin/mcp-servers/:id/authorize`) and
shows the returned link; the prompt itself carries no URL ([MCP-22](mcp-oauth.md#mcp-22)).
*Source: ADR 0018; ADR 0175; ADR 0266; ADR 0276; ADR 0321; ADR 0332; ADR 0350.*
Tested by: `test/chatSessionsPutFields.test.ts` › #3239 — keeps the model and the suggestion cards, without the card action · #3239 — drops a malformed model or nudge list, keeps the turn · idaria-admin#138 — stores a title with a lone surrogate as well-formed text · idaria-admin#138 — keeps an emoji that is whole

<a id="wui-25"></a>**WUI-25** — The browser uploads each file as soon as it is attached (`POST /bot-api/chat/uploads`,
multipart `sessionId` and `file`, [CHN-22](channels-adapters.md#chn-22)); the composer refuses a file over 25 MiB before
upload, and the UI proxy passes 26 MiB (`PROXY_MAX_BODY_BYTES`) so a maximal upload plus its multipart envelope gets
through. The turn names only storage keys (`attachments: [{ storageKey }]`, at most 10 per message). A file removed from
the composer, or one whose upload finishes after its removal, is deleted at once with
`DELETE /bot-api/chat/uploads?sessionId=&storageKey=` (best effort; a failure leaves the file to the chat's deletion).
A sent message keeps name, type and size of each upload (`uploads`, at most 10) so the list survives a reload; the
`uploads` field carries no storage key, while the tool trace of `read_attachment` and `transcribe_recording` keeps it as
the tool input. Every `chat_upload.*` refusal, `415 chat_upload.content_mismatch` and
`429 chat_upload.account_limit` included, maps to the UI's own message in en and de.
*Source: ADR 0310; ADR 0333.*
