### Changed — local passwords follow a strict policy outside development (2026-12-07)

Local accounts sign in with a password alone, and every account is an
administrator, yet every setter accepted any password of 8 characters. The
password policy now has two modes (#2463,
[ADR-0396](../adr/0396-local-password-policy-has-two-modes-strict-outside-development.md),
which supersedes the policy clause of ADR-0113).

`strict` needs at least 15 characters, refuses commonly used passwords and
repeating patterns, and does not count the account's and the instance's own
words (e-mail address, name, `idaria`, host name) towards the length. There are
no digit or symbol rules and no expiry. `relaxed` keeps the old 8 characters
for development stacks. The setup wizard, admin create and reset and the
`ADMIN_BOOTSTRAP_PASSWORD` seed all apply the active mode and name one reason
per refusal (`too_short`, `too_long`, `common`, `contains_identifier`).

**New ENV variable `AUTH_PASSWORD_POLICY`** (`strict` | `relaxed`). Unset, the
mode is `relaxed` only under `NODE_ENV=development` and `strict` otherwise, so
the shipped image and the desktop app are strict and the compose stacks stay
relaxed. A relaxed instance logs a warning on every boot and reports the mode
on the new `GET /api/v1/admin/auth/password-policy` (session required), where
the admin UI reads it. The public `/health` does not report it (ADR-0148), and
`GET /api/v1/auth/providers` carries the two lengths only while the setup
wizard is open.

**What an operator notices after the update.** Nobody is locked out: sign-in
never refuses a stored password. An account whose password the active policy
would refuse is marked at its next sign-in (`password_below_policy_since` on
the user list, one `auth.password_below_policy` audit row); an admin reset
clears the mark. A fresh production install needs a 15-character admin
password in the wizard, and an `ADMIN_BOOTSTRAP_PASSWORD` the policy refuses
falls back to the wizard with a log line that names the reason.

**Auth migration `0004_users_password_below_policy`** adds the nullable column
`users.password_below_policy_at`. Additive and idempotent.

The common-password list ships as truncated SHA-256 digests
(`middleware/src/auth/password-lists/common-passwords.sha256-64.txt`, about 20 KB, built
by `middleware/scripts/build-common-passwords.mjs` from the NCSC / Have I Been
Pwned top 100,000, entries of 12 characters and more). The image holds no
password text, and the check makes no network call. The kernel refuses to
start in strict mode when the file is missing.
