### Fixed — `ctx.http` re-checks every redirect hop (2026-12-07)

`ctx.http` checked the URL a plugin asked for and left redirects to the HTTP client. It now follows
a redirect itself, hop by hop, and every hop passes the same checks as a first URL before a request
is sent to it: scheme, room host prohibition, model endpoint block, the plugin's allow-list or the
`public-web` address check. A hop that fails throws the error a first URL would
(`HttpForbiddenError`, `HttpBlockedAddressError`, `PluginEgressRefusedError`). At most 10 hops per
call; a call still costs one unit of the request budget. Method and body follow the Fetch standard;
a hop to another origin leaves `authorization`, `cookie`, `proxy-authorization` and an explicit
`host` header behind. `redirect: 'manual'` and `redirect: 'error'` passed by the plugin behave as
before, and the returned response still reads `redirected` and `url` of the last hop.

For plugin authors: a host a redirect leads to has to be one the plugin names
(`permissions.network.outbound`), for example the `www.` form of an API host. plugin-api 1.120.0
(documentation of `HttpAccessor` only, no type change).
