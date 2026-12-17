# Authentication and secrets — rules (sign-in, passwords, channel links, directory people)

<!-- Part 4 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/auth/providers`, `kernel/src/auth/{providerRegistry,passwordPolicy,commonPasswords,passwordPolicyBoot,whitelist,userStore}.ts`,
`kernel/src/routes/{adminAuth,adminUsers,authSetup,authLogin}.ts`, `kernel/src/channels/channelIdentityLinks.ts`,
`kernel/src/directory`, `kernel/src/routes/adminDirectory.ts`, `…/harness-agent-runtime/src/resolveTurnOwnerIdentity.ts`
**Decisions:** [ADR-0113](../adr/0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md) sign-in providers,
[ADR-0225](../adr/0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md) channel account links,
[ADR-0300](../adr/0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md) directory people

## Sign-in providers and accounts

<a id="aut-24"></a>**AUT-24** — Every sign-in mechanism implements `AuthProvider` (`kind: 'password' | 'oidc'`); the
login router dispatches by `provider.id`; a new provider is one class plus one registration (the legacy alias `GET
/api/v1/auth/callback` is pinned to `entra`). `LocalPasswordProvider` hashes with argon2id (19,456 KiB, time cost 2,
parallelism 1); `EntraProvider` uses the code flow with PKCE `S256` and a `state` check (mismatch: `400
state_mismatch`). `AUTH_PROVIDERS` (default `local,entra`) is the instance's whitelist; an unknown id is skipped
with a log line, and so is a whitelisted provider without its settings: `GET /api/v1/admin/auth/providers` lists it with
`configured: false` and `missing_settings` (the unset variable names), enabling it is `409 admin_auth.not_configured`. `platform_settings.auth.active_providers` is the
runtime subset an administrator toggles (disabling a provider ends its sessions, [AUT-115](auth-sessions.md#aut-115)); empty, or a subset none of which is whitelisted any more, means all whitelisted.
Enabling a non-whitelisted id is `409 admin_auth.not_in_whitelist`; disabling an unknown id `404
admin_auth.unknown_provider`, the own session's provider `409 admin_auth.self_lockout`, the last active one `409
admin_auth.last_active_provider`; a missing id `400 admin_auth.missing_id`. Toggles are audited
`auth.provider_enable` / `auth.provider_disable` and run one at a time per kernel process. Each decides and writes
from the stored set it reads and locks in its step, never from the registry, which then follows that set. After a
commit of unknown outcome (`503 admin_auth.outcome_unknown`) the registry is brought to the stored set, re-read once that transaction has ended; until then and while
that set cannot be read the next toggle answers `503 admin_auth.provider_set_unverified` and writes nothing.
*Source: ADR 0113.*
Tested by: `test/auth/allowListEveryProvider.test.ts` › signs in an address on the allow-list
Tested by: `test/auth/providerRegistry.test.ts` › registers + retrieves providers · lowercases + dedupes + trims · falls back to "all whitelisted" when stored is null/empty · falls back to "all whitelisted" when nothing stored is whitelisted any more · drops stored ids that are no longer in the whitelist · keeps an unconfigured provider out of the whitelist · names exactly the Microsoft settings that are unset or empty
Tested by: `test/auth/passwordHasher.test.ts` › produces an argon2id-encoded hash with stable parameters
Tested by: `test/auth/adminAuthProvidersRoute.test.ts` › POST /providers/google/enable refuses with 409 not_in_whitelist · POST /providers/local/disable refuses with 409 self_lockout · POST /providers/last/disable refuses with 409 last_active_provider · POST /providers/entra/disable removes entra + persists + audits · POST /providers/entra/enable re-adds entra + persists · two administrators disabling each other's provider leave one active, and the stored set matches · brings the registry to the stored set when the disable did commit · a later enable of another provider does not put the disabled one back · refuses the next toggle while the stored set cannot be read, then recovers · GET /providers lists it as not configured, with the settings it lacks · POST /providers/entra/enable refuses with 409 not_configured and names the missing settings
Tested by: none for PKCE and `state`

<a id="aut-25"></a>**AUT-25** — A `users` row is identified by `(provider, provider_user_id)`: the lower-cased e-mail
for `local`, the IdP's stable id for OIDC (Entra: `oid`); the same person through two providers is two rows, with no
linking between sign-in providers; the session carries `provider` and `sub`. `ADMIN_ALLOWED_EMAILS` (environment,
not vault) gates every provider except `local`: at sign-in an address off the list gets `401 auth.unknown_user`, no
`users` row and no session; on every later evaluation `403 auth.not_whitelisted`. A sign-in that creates the row
first hides old chats of its `sub` ([AUT-43](auth-ownership.md#aut-43)).
Two address rules. A new `local` account (admin create, setup wizard, `ADMIN_BOOTSTRAP_EMAIL` seed) needs
`isValidNewLoginEmail`: a domain of at least two dot-separated labels of letters, digits and hyphens (1 to 63
characters, no hyphen at an edge), the last one at least two characters and not a number; a dotless domain, a bare IP
and an IP literal get `400 admin_users.invalid_email` / `400 auth.setup_invalid_email`, and the seed falls back to the
wizard. A stored address is read with the structural `isValidLoginEmail` (graph `ChannelIdentity`, login-failure
audit), and sign-in checks no format, so an existing account with a dotless domain keeps signing in and keeps its
identity.
One role: `UserRole` is the literal `'admin'` (column default and CHECK); every signed-in account can create users,
mint API keys, read the audit trail and use the danger zone; an unsupported role is refused (400), and so is a body
field the user create or update route does not support (`400 admin_users.unknown_field`, nothing written). Guard rails are
structural: an administrator cannot disable or delete their own row (`409 admin_users.self_lockout`). Creating a
`local` account whose address exists answers `409 admin_users.email_in_use`, also for the request that loses a
concurrent create on the identity indexes of `users`; any other unique violation stays an error. An API key never fills
`req.session`. Accepted by the maintainers: no least privilege among administrators (the audit trail is the only control);
one person with a local and an Entra account has two identities; code assuming "session ⇒ admin" must be found again
when roles arrive.
*Source: ADR 0113.*
Tested by: `test/auth/userStoreUpsert.test.ts` › treats different providers as distinct identities
Tested by: `test/auth/localPasswordProvider.test.ts` › returns success on correct credentials with normalised email
Tested by: `test/auth/allowListEveryProvider.test.ts` › exempts only local accounts · refuses a new provider whose address is not on the allow-list (403) · keeps refusing an unlisted entra session and admitting a local one · applies the same rule in evaluateSessionToken · writes no users row and mints no session for an address off the allow-list
Tested by: `test/auth/entraProviderRevalidate.test.ts` › denies an email that has left the whitelist
Tested by: `test/auth/adminUsersRoute.test.ts` › PATCH /:id refuses an unsupported role with 400 · POST / refuses fields it does not support with 400 and creates nothing · PATCH /:id refuses an unknown status, a non-string name and unknown fields · PATCH /:id still accepts role "admin" and a valid status · PATCH /:id refuses to disable yourself with 409 self_lockout · DELETE /:id refuses self-delete with 409 · POST / rejects duplicate email with 409 · POST / answers 409 email_in_use when the insert loses a race on ${constraint} · POST / does not turn another unique violation into 409 email_in_use
Tested by: `test/auth/loginEmail.test.ts` › refuses a dotless domain, which the rule for stored addresses keeps · refuses a bare IP address, an IP literal and characters outside letters, digits and hyphens
Tested by: `test/auth/adminUsersRoute.test.ts` › POST / refuses an address without a valid domain with 400 admin_users.invalid_email
Tested by: `test/auth/setupRoute.test.ts` › refuses an address without a valid domain with 400 auth.setup_invalid_email and creates no admin
Tested by: `test/auth/bootstrap.test.ts` › refuses an address without a valid domain and leaves the wizard open
Tested by: `test/graphIdentityEmail.test.ts` › keeps the identity of a stored address that a new account could not get
Tested by: `test/auth/localPasswordProvider.test.ts` › signs in an existing account whose address has a dotless domain
Tested by: none for "an API key never fills `req.session`"

## Password policy

<a id="aut-26"></a>**AUT-26** — One `PasswordPolicy` per process. `relaxed`: 8 to 1,024 characters. `strict`: 15 to
1,024, plus two rules; neither mode has composition rules or expiry. Strict refuses a common password (`common`): the
whole folded password matches the bundled list, or it is one shorter unit written twice or more, alone or with up to
two characters before or after. Strict also removes context words before measuring (`contains_identifier`): the
e-mail address, its local part and parts, the mail domain's labels, the display name's words, `idaria`, the instance
host name; words under 4 characters and the top-level domain are ignored; at most 32 context words from 320 characters.
In both modes invisible characters, ill-formed surrogates and padding white space add no length; a run of white space
counts as one space. The minimum counts code points after NFC (or as typed, if fewer); the maximum counts UTF-16 units
as sent (sign-in refuses longer as `invalid_credentials` before lookup); list and context comparison use the same
case-folded NFC form; the password is hashed as sent. Mode: `AUTH_PASSWORD_POLICY=strict|relaxed`, else relaxed only
when `NODE_ENV` is exactly `development` (the image runs strict, compose relaxed); a router given no policy
uses strict.
*Source: ADR 0396.*
Tested by: `test/auth/passwordPolicy.test.ts` › relaxed accepts 8 to 1024 and names what is wrong otherwise · relaxed applies the lengths only · strict needs 15 characters · has no composition rules · refuses a listed password whatever its case · compares the whole password, never a part of it · refuses one unit written again and again · one or two characters before or after a repetition do not rescue it · the account and the product add no length · a password that is long enough without those words is fine · the instance host counts as a context word, its top-level domain does not · ignores words shorter than four characters · a long display name is bounded work · padding nobody has to guess adds no length · a passphrase keeps its spaces, and padding does not hide a listed password · the minimum counts code points after NFC, not UTF-16 units · normalising never makes a password count as longer than typed · the maximum counts UTF-16 units, as sign-in does · sign-in and every setter share one maximum · compares in the same normal form the length is counted in · case folding lets ß and SS meet · an explicit setting wins over NODE_ENV, in both directions · without a setting only NODE_ENV=development is relaxed · a router without a wired policy gets the strict one
Tested by: `test/auth/passwordPolicyWiring.test.ts` › resolves one policy from the setting, NODE_ENV and the public base URL
Tested by: `test/auth/localPasswordProvider.test.ts` › refuses an over-long password before the lookup and before argon2

<a id="aut-27"></a>**AUT-27** — Every setter (setup wizard, admin create, admin reset, `ADMIN_BOOTSTRAP_PASSWORD`)
runs the same check before hashing or writing; a refusal names one reason (`too_short`, `too_long`, `common`,
`contains_identifier`) as `auth.setup_password_<reason>` or `admin_users.password_<reason>`, HTTP 400, with
`min_length` and `max_length`. The environment seed logs the reason, never the value, and falls back to the setup
wizard; a value over the maximum stops the boot. Relaxed warns on every boot; the session-gated `GET
/api/v1/admin/auth/password-policy` reports `mode`, `mode_source`, `min_length`, `max_length`, `common_passwords`;
`/health` says nothing, and the public `GET /api/v1/auth/providers` carries only the two lengths, only while the setup
wizard is open. The list (`common-passwords.sha256-64.txt`, written by `build-common-passwords.mjs` from the NCSC/HIBP
top 100,000 at a pinned, checksummed source; entries of at least 12 code points, 1,197 after folding; each the first 8
bytes of a SHA-256; no password text) is checksum-pinned by a test and replaceable as a whole: an empty file switches it
off with a warning and count 0; a missing or malformed file stops a strict boot; a floor above the minimum refuses to
start. No password check calls out.
*Source: ADR 0396.*
Tested by: `test/auth/setupRoute.test.ts` › refuses each reason with its own code, the limits, and no admin · refuses 1025 code units with 400 auth.setup_password_too_long and creates no admin · /providers names the two lengths while the wizard is open, and nothing after
Tested by: `test/auth/adminUsersRoute.test.ts` › strict: create refuses each reason with its own code and creates nothing · strict: the display name sent with a create counts as a context word · strict: reset judges by the account being reset and writes nothing when it refuses · POST / refuses 1025 code units with 400 password_too_long and creates nothing
Tested by: `test/auth/passwordPolicyWiring.test.ts` › resolves it before the environment seed can set a password · the public /health handler knows nothing about it
Tested by: `test/auth/bootstrap.test.ts` › falls back to the wizard for every reason, names it and never the value · stops the boot on a password over 1024 code units and creates no account
Tested by: `test/auth/passwordPolicy.test.ts` › development is relaxed and warns on every boot · relaxed under production is allowed, and warned about · production is strict, says so once and warns about nothing · admins read the mode, a stranger only the two lengths · loads, covers the strict minimum and holds no password text · knows entries of the source and not their neighbours · strict cannot be built without a list or with one that starts above the minimum · strict over an empty list boots, and says what is missing · strict stops the boot when the list cannot be loaded · a file that is not what the header says is refused · is the file the build script wrote
Tested by: `test/auth/adminAuthProvidersRoute.test.ts` › GET /password-policy describes the active policy · GET /password-policy says when the instance runs relaxed, and why
Tested by: none for "no outbound call for a password check"

<a id="aut-28"></a>**AUT-28** — After a password verified at sign-in, a password the active policy would refuse sets
`users.password_below_policy_at` and writes one `auth.password_below_policy` audit row in one SQL statement (never one
without the other; concurrent sign-ins write one row); the sign-in succeeds, and a failure to record is logged. The mark
is cleared by any password change in the statement that stores the hash and by a sign-in the policy accepts, and is
bound to the verified hash. Column, audit row and log carry no reason or length of the password (the audit names the
policy's minimum); the log names the account by id. The user list shows `password_below_policy_since`; unmarked means
"not known to be below". Accepted by the owner: relaxed can run in production; at 15 characters the list catches little
and keyboard walks are not caught; the mark tells administrators a password is weak; the list's source licence is unstated;
only accounts that sign in are marked and nothing forces a change; a decomposed Unicode password does not verify when
sent composed.
*Source: ADR 0396.*
Tested by: `test/auth/passwordPolicySignIn.test.ts` › signs in, and the store marks the account with its audit row · a verdict that cannot be stored does not fail the sign-in, and the next one tries again · a wrong password, an unknown account and a disabled one learn and mark nothing · judges by the account: its own address is no password · the second sign-in asks nothing of the store and writes no second row · a mark is cleared by a sign-in the active policy is content with · neither the audit row nor the log says why, or how long the password is · the log names the account by id, not by address
Tested by: `test/auth/passwordPolicyWiring.test.ts` › sign-in watches with the same policy
Tested by: `test/auth/userStorePasswordBelowPolicy.pg.test.ts` › concurrent sign-ins mark once and write one audit row between them · a mark whose audit row cannot be written is not set · a password change clears the mark in the statement that stores the hash · a sign-in the policy is content with clears the mark, once · a verdict about another hash than the stored one changes nothing · an existing row starts unmarked
Tested by: `test/auth/adminUsersRoute.test.ts` › users carry the below-policy mark as a time, or null

## Channel account links

<a id="aut-29"></a>**AUT-29** — A channel account is linked to an idaria user only by the kernel, on an
administrator-issued offer: the fact `(channel kind, channel user id) → user` lives on the channel identity node
(`linkedUserId`, `linkedBy`, `linkedAt`, or `linkedDirectoryPersonId`), audited `channel_identity.link` with the
offering administrator as actor, written first (nothing is linked that cannot be recorded: `unavailable`). Linkable kinds:
`telegram`, `teams`, `slack`, `discord`, `whatsapp`, `imessage` (else `unsupported_channel`). The administrator picks from
active accounts (listed only to an administrator session, at most 500); `offerLink` refuses `no_session` and `unknown_user`
(also disabled); the deep link carries an opaque single-use offer id (at most 15 minutes) bound to its channel type and
the validated user, never free text. The plugin redeems with the offer id and the channel user id it received; no
plugin field names the user, and a plugin links only its own channel type. A linked identity resolves to the user's
cluster, from which the kernel derives the turn's user, principal and MCP key (the cluster's IdP subject, else its id);
an Entra account linked before its first sign-in joins its AAD cluster; an unlinked turn runs as its raw channel id; a
cluster joined by e-mail or AAD alone is no link; a graph failure leaves the raw id. A link to a deleted or disabled
account, or one whose account-status lookup fails, is not applied: an origin-stated turn runs as its raw channel id
(as an unlinked one), a turn with a dispatcher-minted `channelIdentity` gets no identity at all; the link stays and
works again once the account is enabled. Unlinking needs an administrator session and a link (`not_linked`), is audited `channel_identity.unlink`,
and gives the identity a fresh cluster; nothing written while linked moves.
*Source: ADR 0225; ADR 0280; ADR 0302.*
Tested by: `test/channelIdentityLinks.test.ts` › offer → redeem links the sender to the account, audited under the offering admin · links nothing it cannot record · lists only active accounts, and only to an administrator session · refuses an offer without a session, for an unknown or disabled account, or a non-channel type · an offer is single-use, bound to its channel type, and expires · a plugin links accounts of its own channel type only · refuses a missing channel user id instead of throwing · links an Entra account that never signed in into its AAD cluster · a link to an account that was disabled later names nobody · unlink needs a session and a link, and gives the sender its own identity again
Tested by: `test/channelIdentityLink.test.ts` › link joins an existing identity to the account cluster · link creates a missing identity in the account cluster · link refuses a cluster that does not exist · unlink gives the identity a fresh cluster of its own · unlink refuses an identity nobody linked
Tested by: `test/channelIdentityLink.pg.test.ts` › link joins an existing identity to the account cluster
Tested by: `test/resolveTurnOwnerLinkedIdentity.test.ts` › a linked Telegram turn runs as the account cluster, with its IdP subject as MCP key · an unlinked Telegram turn keeps running as its raw channel id · a cluster joined by e-mail or AAD alone is not a link · a graph failure leaves the turn on its raw id
Tested by: `test/turnIdentityDirectory.test.ts` › runs as the raw channel id while the account is disabled, without an MCP key · treats a failing account lookup as inactive · a link to a disabled account gives the turn no identity
Tested by: none for "nothing written while linked is moved" and for a link working again once its account is enabled

## Directory people

<a id="aut-30"></a>**AUT-30** — A directory person is not an account: `directory_people` holds one row per `(source,
tenant_id, external_id)` (source `entra`, AAD object id, UPN, mail, display name, `account_enabled`, `status` `active` |
`deprovisioned`, seen, synced, deprovisioned at); no password, session or role; `users` stays the list of web logins.
The source is a channel contribution, the store the kernel's: `CoreApi.registerDirectorySource?(channelId, source)`, one
source per tenant (a GUID), `entra` only from the plugin holding `teams`, the first registrant owns the tenant (a
foreign re-registration throws), deactivation drops the source and keeps the people. Sync runs on registration, every 6
hours and on `POST /api/v1/admin/directory/sync` (`202 { started: true }`, `400 directory.invalid_source`, `404
directory.source_not_registered`, `503 directory.unavailable`, audited `directory.sync`), one run per tenant per
process. A first run reads in full; later runs send the stored delta link; pages apply as they come; the cursor is
stored only after the last page; a rejected cursor starts a full read (during a full read it fails and clears); at most
5,000 pages; a last page without cursor fails the run; state and last error live in `directory_sync_state`.
*Source: ADR 0300.*
Tested by: `test/directoryStore.pg.test.ts` › upserts, finds by object id, lists and deprovisions · keeps the sync cursor only for a completed run
Tested by: `test/directoryService.test.ts` › a tenant belongs to the first plugin that registers it · refuses an Entra source from a plugin that does not serve Teams
Tested by: `test/directorySync.test.ts` › reads in full across pages and stores the delta cursor · a broken full read deprovisions nobody and keeps the old cursor · a source that throws, or ends without a cursor, fails the run
Tested by: none for the 6-hour interval, one run per tenant, and the admin sync route

<a id="aut-31"></a>**AUT-31** — A person is deprovisioned when the delta removes them, `accountEnabled` turns false, or
a completed full read misses them; never after a failed or partial run, and never when a read misses more than half of
at least ten active people (the run fails). Order: audit `directory_person.deprovision` (a failed write is logged and
does not keep a leaver's tokens); per-person MCP tokens revoked and deleted server by server (a failing server sets
`revoke_pending`, retried before every later run); linked channel identities unlinked (audited, system actor); then the
row turns `deprovisioned`. Memory entries, chats and datasets stay (erasure is the user purge). Reactivation needs evidence (the
source reports the account enabled, or a full read lists it enabled); tokens are not restored. Per-person tokens are
keyed on the AAD object id, as an Entra web login's `sub`; a person with a web login is shown with it, nothing else joins
the lists. A Teams turn whose sender is an active person keys `per_user` MCP tokens on the object id (bot-framework `29:`
ids ignored); a deprovisioned or unknown sender gets no directory key. Other channels reach a person only through an
administrator link: the picker lists active people without an Entra account as `directory:<id>`; redeeming joins the
person's Teams cluster; a deprovisioned person can be neither offered nor reported; turns of such a link key on the
person while active, else have no identity (minted) or the raw id. The directory API is session-gated; every administrator act
on it is audited first (`directory.sync`, `channel_identity.unlink`, `directory_person.revoke_connection`). Accepted:
the directory needs Postgres and a Teams plugin with `User.Read.All`; deprovisioning lags Entra by up to 6 hours; a
Teams sender is a person by the plugin's attestation.
*Source: ADR 0300.*
Tested by: `test/directorySync.test.ts` › deprovisions removed and disabled people on a delta read · deprovisions people a completed full read no longer lists · refuses a full read that would deprovision most of the tenant
Tested by: `test/directoryService.test.ts` › audits, revokes, unlinks, then marks; a failed revocation is retried next run · a failed audit write does not keep a leaver active
Tested by: `test/turnIdentityDirectory.test.ts` › keys per_user tokens on the object id of an active person · produces no key for a sender the directory does not list as active · produces no key without a directory · does not key a Telegram sender on the directory by its own id · a minted Teams identity of an active person keys on the object id · runs as the person cluster and keys on the person while active · runs as the raw id once the person is deprovisioned · a person link keys on the person while active, and on nobody after · refuses a link target that names neither an account nor a person
Tested by: `test/directoryConnect.test.ts` › starts a teams-sso flow keyed on the object id of an active person
Tested by: `test/channelIdentityLinksDirectory.test.ts` › lists active people without a web login as directory:<id> · offers, redeems into the person cluster, audits and reports the link · a deprovisioned person can be neither offered nor reported · an administrator unlinks a person link like an account link
Tested by: `test/channelIdentityLink.test.ts` › link to a directory person records the person
Tested by: none for "memories, chats and datasets stay", and for the admin directory routes and their audit rows
