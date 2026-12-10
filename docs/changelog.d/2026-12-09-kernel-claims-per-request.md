### Changed — Kernel routes read the signed-in identity from a kernel-held record (ADR 0449, 2026-12-09)

The session, Teams SSO and API key gates state what they verified in a record the kernel keeps per
request, and kernel code reads only that record (`sessionOf`, `teamsSsoUserOf`,
`apiKeyPrincipalOf`). Everything mounted behind `requireAuth` runs only for a request with a
verified session, and a `session` or `teams-sso` plugin route answers 401 without its caller. The
two OAuth callbacks are routers of their own, outside the session gate. A web chat turn takes its
user from the session only; the `x-user-id` header is no longer read.

For plugins: `req.session` and `req.teamsSsoUser` have the same content as before. They are
read-only now, and assigning them throws. `req.next` passes an error on or ends the request with a
404; a handler continues with the `next` it was called with.
