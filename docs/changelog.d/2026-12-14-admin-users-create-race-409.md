### Fixed — a lost race on creating a user answers 409, not 500 (2026-12-14)

`POST /api/v1/admin/users` checks for an existing account, hashes the password and then inserts the row, as
separate steps. Two requests for the same address (also in different case) could both pass the check; the second
INSERT then hit a unique index of `users` and the request ended as `500 internal` with an unhandled error in the
log, although exactly one account was stored. The route now maps a unique violation on `users_provider_user_unique`
or `users_provider_email_unique` to `409 admin_users.email_in_use`, the answer a request for an existing address
already got, and writes no audit row for it. Any other database error still surfaces as before. Rule: AUT-25 in
`docs/areas/auth-identity.md`. Issue #2995.
