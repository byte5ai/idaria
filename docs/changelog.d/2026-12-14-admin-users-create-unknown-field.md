### Fixed — creating a user refuses fields the route does not support (2026-12-14)

`POST /api/v1/admin/users` read `email`, `password` and `display_name` and dropped every other
body key without an error. A request with `"role":"viewer"` or `"status":"disabled"` answered `201`
and created an active administrator (#2996). The route now answers
`400 admin_users.unknown_field` and names the fields, as `PATCH /api/v1/admin/users/:id` has done
since #1314, and creates no account and no audit row. The Admin UI sends only the three supported
fields and is not affected; a script that sent extra keys now gets the 400 and has to drop them.
Rule AUT-25 in `docs/areas/auth-identity.md` states this for both routes.
