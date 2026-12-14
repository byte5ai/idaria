### Docs — `/setup` answers 403 without the token on an instance that is already set up (2026-12-14)

`POST /api/v1/auth/setup` checks the setup token before the setup state, and the
running process keeps the token it read at boot: a generated one until the
restart after the first admin was created (only the stored row is deleted), a
configured `ADMIN_SETUP_TOKEN` on every boot. In that time a request without
the valid token gets 403 `auth.setup_token_invalid` instead of 410
`auth.setup_locked`, and `GET /api/v1/auth/providers` reports
`setup_token_required: true` next to `setup_required: false`. The docs and the
comment on `AuthDeps.setupToken` described the token as gone once the first
admin exists (#2972). Behaviour is unchanged: AUT-36, `docs/upgrading.md`,
`docs/security-architecture.md` and the handoff doc now describe it, and a test
in `test/auth/setupRoute.test.ts` pins it. A script that wants to know whether
setup is done sends the token and reads the code of the 410
(`auth.setup_locked`); `setup_required: false` only says that the wizard is not
available.
