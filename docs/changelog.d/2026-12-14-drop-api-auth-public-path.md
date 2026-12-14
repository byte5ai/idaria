### Fixed — `/api/auth/*` no longer skips the session gate (2026-12-14)

`STATIC_PUBLIC_PATHS` listed `/api/auth` as a public prefix although the kernel mounts no router under it
(sign-in lives at `/api/v1/auth`). Nothing was reachable through the entry, but a channel route registered
under `/api/auth` would have answered requests without a session, because the channel route registry serves
a route anonymously when its path matches the list. The entry is removed (#3000): a request to
`/api/auth/...` without a session now answers `401 auth.missing` instead of `404 not_found`, the same as any
other `/api` path off the list. `/api/auth` stays a kernel-reserved root that a plugin cannot claim as a
public path (PLG-46). AUT-49 in `docs/areas/auth-access.md` no longer names the prefix, and
`staticPublicPathsClosedSet.test.ts` pins the 401.
