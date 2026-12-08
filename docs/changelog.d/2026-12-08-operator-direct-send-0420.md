### Added — `operatorDirectSend@1`: an agent writes to directory people on an operator grant (ADR-0420) (2026-12-08)

The kernel now publishes the service the contract of #2567 describes. A plugin that declares
`permissions.direct_messages` (channel types) asks for it; the operator answers on the plugin's
consent surface (`PUT /api/v1/admin/runtime/installed/:id/grants`, key `direct_messages`) with a
policy: which agents write, which people (`list` of directory person ids, or the whole
`directory`), `daily_limit_per_recipient` (default 1, at most 5), `daily_limit_total` (required
for `directory`), `rate_per_minute` (default 30, at most 120) and a delivery window (time zone,
weekdays, hours). The kernel validates the policy on write and on read; a stored policy it
cannot read grants nothing. Every grant change is an admin audit row.

Each `send` is decided by the kernel alone and fails closed: no grant, an agent not named, a
person outside the list (checked before the directory), an agent without its own identity on
the channel, outside the window, over a limit, or a call from inside a model turn. A real send
reserves its log row before the channel is called (`sending`, counted under a transaction-level
advisory lock per plugin). A partial unique index on (plugin, key hash) over the key-holding
rows (`sending`, `delivered`, `outcome_unknown`; never dry runs) makes a second send with the
same `idempotencyKey` impossible: `delivered` + `replayed`, `refused: in_flight`, or
`unreachable: outcome_unknown`. A `sending` row older than 10 minutes turns into
`outcome_unknown` and is never sent again. A key reused for another recipient, agent or text is
`refused: idempotency_conflict` (SHA-256 of the request, never the text). Delivery goes through
the existing targeted-send path as the agent's own identity on Teams, as plain text without
mentions, cards or attachments, with the AI disclosure; it opens no subscription, scope or
membership. `runId`/`stepId` come from the Conductor action the call runs in, never from the
caller. Dry runs answer `would_deliver` and are logged.

The send log (`GET /api/v1/admin/runtime/installed/:id/direct-sends`) holds no message text, keeps 90
days and is purged with the person in the user purge. An update that newly declares
`direct_messages` or a channel for it needs the update confirmation (`adds_direct_messages`);
the grant narrows to what the installed version declares and is deleted on uninstall. Migration
`0140_operator_direct_sends.sql` (`plugin_direct_message_grants`, `operator_direct_sends`). No new
environment variable. Open: the policy editor and the send list in `idaria-admin`.

Review follow-ups (#2590): the service name is reserved for the kernel before plugins activate;
the sent text has Markdown and mention characters escaped and bidi/zero-width characters
removed; an unreadable stored policy answers `unavailable`; the rate per minute counts every send
the channel answered; replays, `in_flight` and `idempotency_conflict` are logged (the send list
marks a replay `replayed`); the consent surface fails closed without an agent check; deleting an
agent removes it from every grant; the user purge counts and reports `directSends`.
Second round: both kernel-held names (`operatorDirectSend@1`, `directoryPeople@1`) are reserved
where the service registry is built, before any plugin activates (a plugin taking the name at
boot made the kernel's `provide` throw and end `main()`); `&`, `<`, `>` go out as HTML entities,
bare web addresses stay as typed, and more invisible characters are stripped (soft hyphen,
U+061C, U+180E, U+2028/2029, U+2060–2064, tag characters); an agent delete stops with 503 and an
audit row when its direct-message grants cannot be cleaned up.
