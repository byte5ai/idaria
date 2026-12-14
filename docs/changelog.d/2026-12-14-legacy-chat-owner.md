### Fixed — legacy web chats reach the only account again; unreadable chats answer 404 (2026-12-14)

Chats stored before owners existed belong to the instance's only account, but the resolver
returned that account's `users.id` while chats compare the session `sub` (its `providerUserId`),
so on a single-account instance those chats stayed hidden. The resolver now takes the user store
and returns the sole account's `providerUserId`; the test runs that wiring through a real
`UserStore` (#2845). For a chat whose stored document cannot be parsed, the access check of
turns, steering, agent commands and uploads treats it as a legacy chat, like `saveFromClient`
does: everyone but the resolved legacy owner gets `404 not_found` instead of a 500, and the
owner's `/agent` command returns its confirmation. The owner's own chat turn can still fail
until the web client's next PUT rewrites the document (#2875). No configuration changes.
