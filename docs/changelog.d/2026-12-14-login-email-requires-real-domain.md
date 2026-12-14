### Fixed — a new sign-in account needs an address with a real domain (2026-12-14)

The kernel accepted an address with a dotless domain (`user@intranet`, `admin@localhost`) for a new sign-in account,
while the admin UI's "Add user" dialog refused it (byte5ai/idaria-admin#105). The owner decided that the kernel is the
side that changes. The three places that create an account now use `isValidNewLoginEmail`: the domain needs at least
two dot-separated labels of letters, digits and hyphens (1 to 63 characters, no hyphen at an edge, internationalised
domains included), and the last label has at least two characters and is not a number. A bare IP address and an IP
literal (`user@[10.0.0.1]`) are refused too.

What an operator notices: `POST /api/v1/admin/users` answers `400 admin_users.invalid_email` and the setup wizard
`400 auth.setup_invalid_email` for such an address (both codes existed), and an `ADMIN_BOOTSTRAP_EMAIL` with such an
address on an empty database seeds no administrator: the boot logs that the value is not a valid email and leaves the
setup wizard open, as it already did for any other invalid address.

Existing accounts are untouched and there is no migration. An account that already has a dotless address keeps signing
in, keeps its graph identity and stays in the login-failure audit, because the checks that read a stored address
(`isValidLoginEmail` in the graph's `ChannelIdentity` schema and in the audit) keep the structural rule. Sign-in itself
never checked the format. Rule: AUT-25. See `docs/upgrading.md`.
