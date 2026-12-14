### Fixed — `GET /me` runs the allow-list gate; auth refusals carry a message (2026-12-14)

`GET /api/v1/auth/me` now decides through the same session evaluation as every other gate
(signature, allow-list for every provider but `local`, revocation), so an Entra session whose
address was taken off `ADMIN_ALLOWED_EMAILS` gets `403 auth.not_whitelisted` from the heartbeat
too instead of `200` there and `403` everywhere else (#2837). The plugin audit path
(`ctx.adminSession.recordAdminAction`) drops a session `uid` that is not a uuid, as the kernel's
own writers do, so the row is written with the e-mail actor instead of failing the INSERT
(#2840). Failed password sign-ins, `auth.unknown_provider`, `auth.setup_invalid_email` and the
`/me` refusals now answer `{ code, message }`; a failed password sign-in carries the fixed message
`sign-in failed`, never the provider's text. Rate-limited and busy sign-ins keep
`{ code, retry_after_s }` (#2841). The bare `?flag` consent on
`allow_downgrade` and `confirm_blueprint` stays as it is (AUT-34). No configuration changes.
