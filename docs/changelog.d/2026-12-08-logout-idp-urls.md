### Fixed — sign-out names an IdP sign-out URL only for that IdP's session (#2621) (2026-12-08)

`POST /api/v1/auth/logout` without a session cookie, or with one that does not verify (garbage,
expired), answered with the sign-out URL of every active OIDC sign-in method. The web UI sends the
browser to the first one, so a password user whose session had expired landed on the Microsoft
sign-out page. The route now names an IdP sign-out URL only for a session minted by that provider;
otherwise `logout_urls` is empty and the UI lands on idaria's sign-in page, as the API type in
idaria-admin already describes. An IdP session whose idaria cookie already expired therefore gets
no IdP sign-out URL either; the route cannot tell which method an unverifiable cookie came from. No migration, no new environment variable.
