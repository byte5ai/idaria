### Fixed — saving a user without a change no longer writes a `user.update` audit row (2026-12-14)

`PATCH /api/v1/admin/users/<id>` recorded `user.update` in `admin_audit` for every accepted
request, also for `{}` and for the admin UI's Save, which always sends `display_name` and
`status`. The row then showed the same account before and after, apart from `updated_at`,
which a trigger moves on every UPDATE, and suggested an edit that never happened. The route
now compares the stored view before and after the write and records the row only when a
field other than `updated_at` differs; the answer stays 200 with the account. Everything
else the route does on such a request is unchanged. Rule: AUT-33 in `docs/areas/auth-api.md`.
Issue #3004.
