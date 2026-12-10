### Fixed — one allow-list rule for every sign-in provider (#2653, #2647) (2026-12-08)

The session gate (`evaluateSessionToken`, so `requireAuth`, `ctx.operatorAuth`, the channel
WebSocket upgrade and `POST /renew`) applied `ADMIN_ALLOWED_EMAILS` only to `entra` sessions.
It now gates every provider but `local` through one helper, `passesAllowList`
(`auth/whitelist.ts`), so a sign-in provider added later fails closed with 403
`auth.not_whitelisted` until its people are on the list. The tool-access authority
(`accessScopes/toolAuthority.ts`) judges an account's standing with the same helper, and the OIDC callback applies it before it
writes a `users` row or mints a session. A refused OIDC callback answers with its code only
(`auth.unknown_user`, …); the provider's message goes to the server log. Nothing
changes for today's providers (`local`, `entra`). `middleware/.env.example` now says what a
disable does to the sign-in device cookie: it suspends the cookie, and a re-enable without a
password reset lets it count again; a password reset ends it (as `docs/security-architecture.md`
§10m already described).
