### Fixed — the memory purge reports the direct-send log (ADR-0420) (2026-12-08)

The user purge already counted and deleted the person's rows of the operator direct-send log
(`operator_direct_sends`), but `POST /api/v1/admin/memory/purge/preview` and
`DELETE /api/v1/admin/memory/purge` did not return the numbers. The preview now carries
`directSendCount` and the report `directSendsDeleted`, both only when the log was counted (user
axis, a log the backend can reach); absent means "not counted", not zero, and a log the backend
cannot reach stays named in the `user_layers_unsupported` warning. The admin UI shows both
(idaria-admin#70). No migration, no new environment variable.
