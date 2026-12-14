### Fixed — a channel's turn keeps its message ids and speaker (2026-12-14)

`readTurnOrigin` now keeps the `channelChatId`, `messageId`, `replyToMessageId` and `speaker` a
channel plugin states on a turn it drives through `CoreApi.handleTurnStream` (#2897). The ids pass
only as non-empty strings of at most 512 characters and stay verbatim; a speaker passes only with a
bounded `kind`, `id` and optional `displayName`. A bad field is dropped on its own, as a bad
`principal` or `chatType` already was. Before, these fields reached the turn only through the
`chatAgent@1` facade, so an upload sent in reply to a plugin's message was not bound to it on the
main channel path (#2900), and moderators and reply-bound tools did not see the reply id. CHN-10
and CHN-21 state the new behaviour.
