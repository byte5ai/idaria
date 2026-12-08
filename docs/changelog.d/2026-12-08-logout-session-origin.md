### Fixed — sign-out acts only on requests from idaria's own site (#2623) (2026-12-08)

`POST /api/v1/auth/logout` now answers 403 `auth.cross_site_refused` to a request the browser
marks `Sec-Fetch-Site: cross-site`, and changes nothing for it: no server-side sign-out and no
cookie cleared. For every other request the route clears only the cookies the request carried
(`idaria_session`, `idaria-ui-prefs`); a valid session still ends every session of the user as
before (ADR-0106). The web UI calls the route from its own origin and is unaffected. No
migration, no new environment variable.
