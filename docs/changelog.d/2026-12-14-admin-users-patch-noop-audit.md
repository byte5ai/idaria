### Fixed — saving a user without a change is no longer an update (2026-12-14)

`PATCH /api/v1/admin/users/<id>` recorded `user.update` in `admin_audit` for every accepted
request, also for `{}` and for the admin UI's Save, which always sends `display_name` and
`status`. The row then showed the same account before and after, apart from `updated_at`,
which a trigger moves on every UPDATE, and suggested an edit that never happened. Such a
request also ran the follow-ups of a status change although the status stayed: saving an
already disabled account moved its session version and announced its sessions as ended,
saving an already active one cleared its sign-in backoff, and both dropped the cached
device-cookie epoch.

The route now acts only on a field whose value differs from the stored account. When none
does, it answers 200 with the account and does nothing else: no UPDATE, no audit row, no
follow-up. A `status` the account already has is not a status change, also next to a real
rename. Every request that does change a field writes one `user.update` row as before.

What an operator notices: clicking Save on an active account no longer lifts its sign-in
backoff as a side effect. The administrator unlock is a password reset or a real re-enable
(disable, then enable), as `docs/security-architecture.md` describes it; a restart clears
the limiter too. Rule: AUT-33 in `docs/areas/auth-api.md`. Issue #3004.
