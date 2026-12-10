### Changed — channel routes run only with a session (2026-12-10)

ADR 0452: routes and routers a channel registers through `core.registerRoute` or
`core.registerRouter` now run only for a request with a verified session. The kernel puts its
session check into every such mount and calls the channel's handler from inside it, inside and
outside `/api`, the same way as for `session` plugin routes (ADR 0449). Without a session a request
reaches a channel route only on a path of the kernel's public path list (the Bot Framework webhook,
the public API chat) or through one of two read-only registrations of named channels on a closed
transition list (`src/channels/channelRouteTransition.ts`) that published plugins use today; a test
pins the list and it only shrinks. A session a kernel gate already verified for the request is not
verified again. A channel registers routes, routers and WebSocket endpoints under its own plugin id
only; another id is refused. The 503 of a deactivated channel no longer names the channel. A channel router on a broad prefix now answers 401 for a request without a
session instead of passing it on. `registerRoute` and `registerRouter` leave with the next major of
`@idaria/channel-sdk`; their `@deprecated` comments come with the 0.4.1 bump (#2747), not with this
change; new channel code
registers through `ctx.routes`. ADR 0135 and ADR 0105 are superseded in part.
