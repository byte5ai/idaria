# Web UI — rules (the web chat: background streams, the browser chat cache)

<!-- Part 2 of the web-ui spec; see web-ui.md for the parts. UI paths are relative to the idaria-admin root at the
pinned commit, kernel paths to `middleware/`. -->

**Code:** idaria-admin `src/lib/core/{stream-store.tsx,chat-sessions.ts,chat-cache-key.ts}`,
`src/features/workbench/`, `src/components/shell/session-provider.tsx`; core `middleware/src/routes/chatSessions.ts`

## Background streams

<a id="wui-8"></a>**WUI-8** — Background-stream state never reaches the user through toasts or floating notifications;
it shows on the session's own chat tab as a marker, and errors render inline in the turn. The stream store keeps at
most 12 records (active plus recently ended); over capacity the oldest ended records go first, and an ended record is
collected 5 minutes after it ends, so a marker is still there when the user comes back. A polite live region on the tab
strip announces exactly what the marker shows, including records that had already ended when the strip mounted. Every
transition that changes the active session (select, create, close) runs the dismissal rule: close drops the session's
record; the unread marker clears on select only, and select forgets only a `done` record (`error`, `aborted` and
running records stay, because the recovery banner and the inline error read them and a running record drives the stop
button and the composer lock), so a background error re-flags its tab after a view-and-leave. The marker states
differ without colour: running shows the agent dot, done the word "ready", error a danger dot with a title and
screen-reader text. Known deviation: see DRIFT.md D-148. Accepted by the maintainers: background-stream state is
visible only on the chat page (the floating chat bubble shows only the active session's running state); stopping a
background stream takes an extra click (open the tab, then stop).
*Source: ADR 0006.*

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
[CHN-26](channels-turns.md#chn-26). Known deviation: see DRIFT.md D-149.
*Source: ADR 0397.*

<a id="wui-10"></a>**WUI-10** — A cached chat records `ackedBy` (the installation that stored it, from the `PUT` answer
or because it was read from the server). On load, a chat only the browser has is pushed only if never acknowledged; an
acknowledged chat the server no longer lists is read once more: `404` drops it from the cache without a push, any
other outcome keeps the local copy unpushed. The reconcile's `PUT`s start only after its result is committed; chats
both sides have keep the catch-up rules of #1071. On the first load after the upgrade the unkeyed cache
(`odoo-bot-chat-sessions`) is taken over only for chat ids the server lists for this account, marked acknowledged; the
rest is dropped without a push, and `odoo-bot-chat-sessions`, `odoo-bot-chat-active-id` and `odoo-bot-scope` are
removed. No import of chats into another installation is offered, and there is no operator tool for it; chats that
already crossed over are deleted by their owner. Accepted by the owner: restoring an older backup drops from each
browser's cache the chats created after that backup, without pushing them back; never-acknowledged chats in the old
unkeyed cache, or cached for another installation when the browser switches, are lost once; without a list answer the
chat page shows no cached chats.
*Source: ADR 0397.*
