# 0396 — The local password policy has two modes, and is strict outside development

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Owner (decisions of 2026-12-07 on issue #2463), sweep 5 cluster S5-04
- **Supersedes:** the password-policy clause of
  [ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md)
  ("one password policy of 8..1024 characters for sign-in and every setter"). The rest of
  ADR-0113 stands.

## Context and Problem Statement

A local account signs in with a password and nothing else, and every account is a full
administrator (ADR-0113). Until now every setter accepted any password of 8 to 1024
characters, on a developer's laptop and on a deployed instance alike. Sign-in is rate
limited (ADR-0109) and hashes are argon2id, but neither helps against `password1` on an
instance that is reachable from the internet. NIST SP 800-63B-4 asks for at least 15
characters where the password is the only factor, a comparison with commonly used
passwords, no composition rules and no periodic rotation.

Development stacks need the opposite: `docker compose up`, a short seed password, no
friction. Which rule applies where, how does the kernel know where it is, what does the
strict rule contain, and what happens to accounts whose password was set under the old
one?

## Decision Drivers

- A deployed instance must not accept a weak admin password, and must not need to know
  about this decision to be safe.
- Development stacks (`docker-compose.yaml`, `scripts/dev-env`, the `idaria-dev` seeds)
  keep working without new setup.
- A deployment that ended up with the weak rule must be able to see it.
- No outbound call for a password check; air-gapped installs behave the same.
- No setter may store a password that sign-in then refuses (the invariant ADR-0113's
  single rule protected).
- The operator UI states the rule the kernel enforces, not a copy of it.
- An account must not be locked out by a rule change.

## Considered Options

How the kernel knows where it runs:

- **A — `NODE_ENV=production` alone** (the precedent of ADR-0260).
- **B — A setting `AUTH_PASSWORD_POLICY`, strict by default everywhere**; the development
  stacks set `relaxed`.
- **C — A setting whose default follows `NODE_ENV`, plus a visible warning while relaxed.**

What the strict rule contains:

- **D — 15 characters, an offline list of common passwords, context words, no composition
  rules.**
- **E — 12 characters** with the same checks (OWASP's lower bound).
- **F — A strength estimator** (zxcvbn) instead of fixed rules.
- **G — An online breach check** (Have I Been Pwned range API), opt-in.

Existing accounts:

- **H — Leave them alone.**
- **I — Mark them and write an audit row when a sign-in shows the password is below the
  rule.**
- **J — Force a change at the next sign-in.**

## Decision Outcome

Chosen: **C**, **D** and **I**. The owner decided the open points on 2026-12-07: 15
characters, not 12; a warning, not a refusal, while relaxed; the bundled offline list and no
online check; marking with an audit row and no forced change; the warning on an
authenticated surface and not on `/health`; the list shipped as digests.

**Two modes** (`auth/passwordPolicy.ts`, one `PasswordPolicy` object per process):

- `relaxed`: at least 8 characters, at most 1024. Nothing else.
- `strict`: at least 15 characters, at most 1024, and
  1. not a commonly used password: the whole password, folded, is compared with the bundled
     list. A password that is one shorter unit written two or more times (`aaaaaaaaaaaaaaa`,
     `passwordpassword`), alone or with up to two characters in front or behind
     (`passwordpassword1`), counts as common too, because it only pads a short secret to the
     minimum;
  2. long enough without its context words. The e-mail address, its local part and the
     parts of it, the mail domain's labels, the words of the display name, the product name
     `idaria` and the instance's host name (`PUBLIC_BASE_URL`) are removed from the folded
     password; what remains must still have 15 characters. Words shorter than four
     characters and the top-level domain are ignored. The rule is "these words add no
     length", not "these words are forbidden": a long passphrase may contain the product
     name.
- Neither mode has composition rules (digits, symbols, mixed case) or an expiry.
- In both modes only the password's significant text is counted and compared: characters
  that cannot be seen (zero-width characters, variation selectors), ill-formed surrogates
  and padding white space add no length. A run of white space counts as one space, so a
  passphrase keeps its spaces and `password` followed by seven spaces is eight characters.

**The mode.** `AUTH_PASSWORD_POLICY=strict|relaxed` decides. Unset, the mode is `relaxed`
only when `NODE_ENV` is exactly `development`, and `strict` otherwise: an unset or
misspelled `NODE_ENV` is not a development stack. The shipped image and the desktop app
run `production` and are strict; the compose stacks pin `development` and stay relaxed.
A router that was given no policy uses the strict one, so a forgotten wiring cannot weaken
an instance.

**Relaxed is allowed anywhere, and never silent.** The kernel logs a warning on every boot
and reports the mode on `GET /api/v1/admin/auth/password-policy`, where the admin UI reads
it and shows a warning. The owner's first answer named `/health` as a third place. `/health`
is public, and [ADR-0148](0148-build-stamp-is-the-version-of-record-and-health-reports-it.md)
and [ADR-0112](0112-secret-vault-and-credential-keychain-two-master-keys.md) rule that it
does not tell a stranger about a weak posture; pointed to them, the owner chose the
authenticated endpoint. For the same reason the public `GET /api/v1/auth/providers` carries
the two lengths only while the setup wizard is open, and never the mode. The lengths give
the mode away to anyone who reads them in that window (8 is relaxed); the instance has no
account then, and the field is gone once the first admin exists. The authenticated endpoint
also reports how many entries the common-password list holds.

**Units.** The minimum counts Unicode code points after NFC, or as typed where that is
fewer (a few characters are split by NFC; normalising never makes a password count as
longer). The maximum counts UTF-16 code
units of the password as sent, the unit sign-in has always used: it bounds the cost of one
argon2 run, and it keeps the invariant that whatever a setter stores, sign-in accepts. A
password within the maximum in UTF-16 units is within it in code points. Comparison with
the list and with context words uses the same NFC form, case-folded. The password is hashed
as sent; normalisation is for counting and comparing only, so existing hashes keep
verifying.

**Every setter, one reason each.** The setup wizard, admin create, admin reset and the
`ADMIN_BOOTSTRAP_PASSWORD` seed call the same check before they hash or write. A refusal
names its reason: `too_short`, `too_long`, `common`, `contains_identifier`, as
`auth.setup_password_<reason>` and `admin_users.password_<reason>` (HTTP 400, with
`min_length` and `max_length`). The environment seed logs the reason and falls back to the
wizard; a value over the maximum still stops the boot, as before.

**The common-password list** ships as
`middleware/src/auth/password-lists/common-passwords.sha256-64.txt`,
written by `middleware/scripts/build-common-passwords.mjs`:

- Source: the 100,000 most frequent passwords of Have I Been Pwned's Pwned Passwords, as
  published by the UK National Cyber Security Centre in 2019, taken from the SecLists copy
  at a pinned commit and verified by checksum (retrieved 2026-12-07). No source states a
  licence for the file itself: SecLists is MIT as a collection, the NCSC's terms cover Crown
  content, Have I Been Pwned calls the data free to use.
- Only entries of at least 12 code points are kept (1,197 after folding): a shorter password
  is refused as too short before the list is asked. The policy refuses to start when the
  list's floor is above its minimum.
- Each entry is stored as the first 8 bytes of the SHA-256 of its folded form. The
  repository and the image hold no password text and none of the personal names the long
  entries contain. A password that is not on the list matches by accident with a
  probability of about 1,197 / 2^64 (7 in 10^17).
- The file is replaceable as a whole. A file with no entries switches the list off, with a
  boot warning and a count of 0 on the authenticated endpoint; a missing or malformed file
  stops the boot in strict mode. A unit test pins the shipped file's checksum, because a
  change to the digests cannot be read in a review.

**Existing accounts.** The server stores a hash and cannot judge a password it does not
see. It sees one at sign-in. After a password has verified, `LocalPasswordProvider` runs
the same check a setter would. A password the active policy would refuse sets
`users.password_below_policy_at` (auth migration `0004`) and writes one
`auth.password_below_policy` audit row; the sign-in succeeds. Mark and audit row are one SQL
statement: there is never one without the other, and concurrent sign-ins write one row
between them. The mark is cleared by any
password change, in the statement that stores the new hash, and by a sign-in the policy is
content with. It is bound to the hash that was verified, so a verdict about an old password
cannot land on a new one. Column, audit row and log line carry no reason and no length, and
the log line names the account by id only. The
user list shows the mark (`password_below_policy_since`). An account that has not signed in
since the rule changed is not marked: unmarked means "not known to be below", not "checked".

### Consequences

- 🟢 **Good:** A deployed instance refuses weak admin passwords without any configuration;
  development keeps its eight characters.
- 🟢 **Good:** A compose deployment that still pins `NODE_ENV=development` sees the
  consequence at every boot and in the UI, instead of silently running the weak rule.
- 🟢 **Good:** The UI reads lengths and mode from the kernel; its own constants are gone.
- 🟢 **Good:** Nothing is sent anywhere, and the image carries no leaked password text.
- 🔴 **Bad:** The relaxed warning is advice. An operator can run relaxed in production.
- 🔴 **Bad:** At 15 characters a list of breached passwords catches little (331 of the
  100,000 source entries are that long). The repetition and context rules carry more of the
  weight than the list; passwords such as a keyboard walk plus a year are not caught.
- 🔴 **Bad:** The mark tells every operator, and anyone who can read the `users` table,
  that an account's password is short, common or built from its own name. It says no more
  than that, and an operator can reset any password anyway.
- 🔴 **Bad:** The licence of the source list is not stated anywhere; shipping digests of a
  1,197-entry subset is the mitigation, not a grant.
- ⚪ **Neutral:** Follow-up work, not part of this decision: a self-service password change,
  which is the precondition for forcing one (option J); a lower minimum for accounts with a
  second factor once local MFA exists (NIST allows 8 there; the list must then be rebuilt
  with a lower floor); an opt-in online breach check (option G), which is an outbound call
  under [ADR-0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md);
  normalising the password before hashing (today a password set in decomposed form does not
  verify when another device sends it composed), which needs a fallback verify for existing
  hashes.
- ⚪ **Neutral:** An `ADMIN_BOOTSTRAP_PASSWORD` the policy refuses leaves the instance
  unclaimed behind the setup token, as a too-short one always did. Under strict that now
  includes values of 8 to 14 characters; the log names the reason.
- ⚪ **Neutral:** Desktop installs are strict. The app is single-user and bound to
  loopback, and it holds real data.

## Pros and Cons of the Options

### A — `NODE_ENV=production` alone

- 🟢 No new setting; same signal as ADR-0260.
- 🔴 `docker-compose.yaml` defaults to `development`; a deployment that forgets to drop the
  override gets the weak rule and nothing says so. No way to run strict in development.

### B — A setting, strict by default everywhere

- 🟢 Explicit.
- 🔴 The compose file that is also used for deployments would have to set `relaxed`, which
  is the same trap as A with one more variable.

### C — A setting whose default follows `NODE_ENV`, plus a warning

- 🟢 Development needs no setup, images are strict, a misconfiguration is visible, and both
  directions can be forced.
- 🔴 A warning does not enforce anything.

### D — 15 characters, offline list, context words

- 🟢 Matches NIST for a single-factor password; works offline; every refusal has a reason.
- 🔴 More friction at setup; the list is thin at this length.

### E — 12 characters

- 🟢 Less friction.
- 🔴 Below what NIST requires for a password that is the only factor.

### F — Strength estimator

- 🟢 Catches patterns a list misses.
- 🔴 A score is hard to explain in an error message, differs between library versions, and
  adds a dependency with large dictionaries to the kernel and the UI.

### G — Online breach check

- 🟢 By far the best coverage.
- 🔴 An outbound call to a third party during account setup; not available air-gapped.
  Rejected for now by the owner, kept as a follow-up.

### H — Leave existing accounts alone

- 🟢 Nothing to build.
- 🔴 Weak passwords set before the change stay invisible.

### I — Mark and audit at sign-in

- 🟢 Nobody is locked out; operators see which accounts to reset.
- 🔴 Only accounts that sign in are found; the mark is a small disclosure.

### J — Force a change at the next sign-in

- 🟢 Closes the gap.
- 🔴 Needs a self-service password change, which does not exist; without it a forced change
  is a lock-out on a single-admin install.

## More Information

- Issue #2463.
- Code: `middleware/src/auth/{passwordPolicy,passwordPolicyBoot,commonPasswords}.ts`,
  `auth/providers/LocalPasswordProvider.ts` (`watchPolicy`), `auth/bootstrap.ts`,
  `auth/userStore.ts` (`recordPasswordPolicyVerdict`),
  `auth/migrations/0004_users_password_below_policy.sql`,
  `routes/{authSetup,auth,adminUsers,adminAuth}.ts`,
  `middleware/scripts/build-common-passwords.mjs`.
- Tests: `middleware/test/auth/{passwordPolicy,passwordPolicySignIn,passwordPolicyWiring,bootstrap,setupRoute,adminUsersRoute,adminAuthProvidersRoute}.test.ts`,
  `test/auth/userStorePasswordBelowPolicy.pg.test.ts`.
- Docs: `docs/security-architecture.md` §10m ("Password policy"), `middleware/.env.example`,
  `docs/middleware-agent-handoff.md` §10.
- Operator UI: `byte5ai/idaria-admin` reads the policy from the kernel (ADR-0364).
- Related: [ADR-0103](0103-first-admin-setup-token-and-atomic-creation.md),
  [ADR-0106](0106-operator-sessions-stateless-jwt-with-server-side-revocation.md),
  [ADR-0109](0109-password-sign-in-rate-limiting-pairs-and-device-cookie.md),
  [ADR-0260](0260-dev-endpoints-are-loopback-only-in-production.md).
- Reference: NIST SP 800-63B-4, section 3.1.1.2.
