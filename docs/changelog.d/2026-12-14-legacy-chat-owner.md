### Fixed — legacy web chats reach the only account again; unreadable chats answer 404 (2026-12-14)

Chats stored before owners existed belong to the instance's only account, but the resolver
returned that account's `users.id` while chats compare the session `sub` (its `providerUserId`),
so on a single-account instance those chats stayed hidden. The resolver now takes the user store
and returns the sole account's `providerUserId`; the test runs that wiring through a real
`UserStore` (#2845). A turn, steer, agent command or upload into a chat whose stored document
cannot be parsed no longer ends in a 500: the access check treats it as a legacy chat, like
`saveFromClient` does, so only the resolved legacy owner passes and everyone else gets
`404 not_found` (#2875). No configuration changes.
