# Authentication and secrets — rules (credential keychain and broker)

<!-- Part 2 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/credentials` (`broker.ts`, `brokerOutbound.ts`, `brokerResponse.ts`,
`requestMatching.ts`, `brokerEligibility.ts`, `asks.ts`, `credentialBrokerTools.ts`, `credentialBrokerWiring.ts`,
`credentialAskNotices.ts`), `kernel/src/routes/credentialAsks.ts`, `kernel/src/routes/adminCredentialGrants.ts`,
`kernel/packages/harness-channel-sdk/src/credentials.ts`
**Decisions:** [ADR-0102](../adr/0102-credential-broker-stamps-secrets-and-owner-only-asks.md) credential keychain

## Credentials and grants

<a id="aut-13"></a>**AUT-13** — Two kinds: `service` (organisation-wide, no owner, reached only through the broker)
and `personal` (exactly one owner, who is asked); the database enforces owner for `personal` and none for
`service`. The broker is the only reader of secret material. A credential is written once; only revocation changes
a row. An egress declaration is `host`, `injectionScheme` (`bearer`, `header`, `basic-password`, `query-param`;
`injectionKey` required for `header` and `query-param`), `allowedMethods`, `pathPrefixes`. Grants are their own
table: mode `once` or `standing`, a non-empty purpose, an expiry (required for `once`), revocation and an optional
agent binding `agent_id` (TEXT, never blank, no foreign key; a deleted agent's grant matches no caller). A grant is
active only if not revoked, not a consumed `once`, and before `expiresAt` (exclusive). Stores do not own the pool
and throw on failure; they never report "no grant" or `false` for an outage. Postgres is used when a pool exists,
else memory (lost on restart).
*Source: ADR 0102; ADR 0394.*
Tested by: `test/postgresCredentialStore.pg.test.ts` › a personal credential requires an owner (CHECK constraint) · a "once" grant needs an expiry — the DB CHECK backs up validateNewGrantInput
Tested by: `test/credentialKeychainDataModel.test.ts` › rejects an empty purpose · rejects a "once" grant with no expiry · a revoked grant is never active, expiry notwithstanding · a grant expires strictly at its expiry instant · a consumed "once" grant is inactive even before its expiry
Tested by: `test/postgresCredentialStoreFailure.test.ts` › activeGrant rejects rather than resolving undefined · markGrantConsumed rejects rather than reporting false
Tested by: `test/postgresCredentialAskStoreFailure.test.ts` › getAsk rejects rather than resolving undefined
Tested by: `test/credentialStoreFactory.test.ts` › picks the in-memory backend when no pool is given · picks the Postgres backend when a pool is given
Tested by: `test/credentialGrantAgentBindingMigration.pg.test.ts` › refuses a blank binding: it would read as bound and match no agent

## The broker

<a id="aut-14"></a>**AUT-14** — The broker serves a credential that carries an egress declaration, whatever its kind
(else `no-egress-declaration`); a malformed declaration (host not a plain `host[:port]`, or a missing
`injectionKey`) is `invalid-broker-declaration`; any kind other than exactly `service` gets the personal rules, and a
`personal` credential is served only when `createdBy` is its owner (else `declaration-not-by-owner`). It checks
credential, grant, host, method and path; all non-mutating checks run before a `once` grant is consumed; the atomic
consume is the last gate, and it fails for a grant consumed, revoked or expired meanwhile (a lost race is
`grant-consumed-concurrently`, never a double dispatch). Then it decrypts, stamps the secret itself and returns only
the response; the caller never receives the secret. GET or HEAD with a body is `invalid-request`; a secret shorter
than 8 characters (or a `basic-password` password segment) is `secret-too-short`, both before any consume.
*Source: ADR 0102; ADR 0394.*
Tested by: `test/credentialBroker.test.ts` › allows a matching request and stamps a bearer token onto the outbound call · the caller never receives the secret in the response · a "once" grant that fails host/path checks is NOT consumed · a "once" grant is consumed after use · a lost race on a "once" grant denies with grant-consumed-concurrently · a "standing" grant permits repeated use · header injection scheme uses the declared injectionKey · basic-password scheme base64-encodes the secret · query-param scheme appends the secret to the URL · denies: a header-scheme credential missing its injectionKey · denies: a `personal` credential without an egress declaration · denies: a `service` credential with no broker declaration · denies: a secret too short for the response scrub · denies: a basic-password secret whose password segment is too short
Tested by: `test/credentialBrokerPersonal.test.ts` › keeps host, method and path of the declaration, and a refused request does not use up the approval · a declaration somebody else set is not used · a kind the broker does not know is treated like a personal credential · eligibility reads stored facts only · a one-time grant revoked after it was read is not used: the consume is the last gate
Tested by: `test/credentialBrokerWirePath.test.ts` › denies a declared host that is not a plain host[:port] before the once grant is consumed
Tested by: `test/postgresCredentialStore.pg.test.ts` › markGrantConsumed refuses a grant that was revoked or has expired

<a id="aut-15"></a>**AUT-15** — Host, method and path: a different host is `host-not-allowed` (trimmed, lower-cased,
port kept); a method outside `allowedMethods` is `method-not-allowed`; a path outside every prefix is
`path-not-allowed`, and an empty prefix list allows nothing. Paths are matched as they go on the wire: request path
and prefixes are `path.posix`-normalised and serialised as `fetch` does; a prefix matches only on a `/` boundary
(`..`, `%2e%2e`, `\` and `/v1extra` do not pass `/v1`); a path with a control character, an embedded scheme or
authority (`x://`, `//`) or a backslash is refused; a prefix that would widen when serialised matches nothing.
*Source: ADR 0102.*
Tested by: `test/credentialBroker.test.ts` › denies (SSRF prevention): the request names a host DIFFERENT from the credential's declared host · denies: a method not in allowedMethods · denies: a path outside every declared prefix · denies (traversal): a path that normalises OUTSIDE the declared prefix
Tested by: `test/credentialRequestMatching.test.ts` › does NOT strip a port · false for an empty prefix list · THE traversal case: clamps at root rather than escaping it · does NOT match a sibling path that merely shares a string prefix · resolves percent-encoded dot segments · refuses a backslash in the path · refuses a path that embeds a scheme · a prefix that would widen or be rewritten when serialised matches nothing
Tested by: `test/credentialBrokerWirePath.test.ts` › refuses an escape before the once grant is consumed · sends and audits exactly the wire path

<a id="aut-16"></a>**AUT-16** — Every violation denies, is counted (streak alert at 5 consecutive denials) and, with
an audit sink, emits an audit event; a store failure denies as `store-unavailable`. Denials read `credential broker
denied the request: <reason>` and carry no secret, raw declaration or store error. Redirects are never followed (a 3xx
returns with a scrubbed `location`); one timeout covers headers and body (20 s); the body is read under a 1 MiB cap
and truncated with `truncated: true`; a failed dispatch is `upstream-timeout` or `upstream-unreachable` without URL or
error. Caller headers pass a static allow-list (`accept`, `accept-language`, `content-type`, `content-language`,
`if-match`, `if-none-match`, `if-modified-since`, `if-unmodified-since`, `idempotency-key`, `user-agent`,
case-insensitive, no `x-*`); a header colliding with the injected one is dropped; dropped names are audited. The
secret is scrubbed (`[REDACTED]`) from response headers and body in every form: raw, base64, URL-encoded (either hex
case), form-encoded, WHATWG query, JSON-escaped, trimmed. Accepted: no break-glass (an owner who left blocks their
credentials); vendor headers like `Notion-Version` cannot be sent.
*Source: ADR 0102.*
Tested by: `test/credentialBroker.test.ts` › fails closed when the store throws · the underlying store error message never reaches the thrown denial · emits an audit event for every denial, never containing the secret · emits an audit event for an allow too, carrying only the fingerprint · records metrics for both allow and deny outcomes · a caller-supplied Authorization header cannot override or discover the injected one · a lowercase `authorization` caller header cannot sit next to the injected one
Tested by: `test/credentialBrokerMetrics.test.ts` › fires the alert exactly once per streak, at the threshold
Tested by: `test/credentialBrokerEgress.test.ts` › does not follow a 302 to another host, and scrubs the Location · aborts an upstream that sends headers and then trickles forever · aborts an upstream that never sends headers · caps a 50 MB body without buffering it · an unreachable upstream denies as upstream-unreachable without the secret-bearing URL · a fetch error whose message and cause carry the URL is not propagated · a caller header cannot duplicate the injected header, and ambient headers are dropped · scrubs an echoing upstream in every encoding
Tested by: `test/credentialBrokerOutbound.test.ts` › drops an allow-listed caller header that collides with the injectionKey, case-insensitively
Tested by: `test/credentialBrokerResponse.test.ts` › scrubs the raw, base64, URL-encoded and form-encoded forms · scrubs the JSON-escaped form · a secret straddling the cap leaves no prefix of any form at the tail · leaves a secret shorter than the floor unscrubbed — the documented floor
Tested by: `test/credentialBrokerEgressRequest.test.ts` › scrubs the wire (trimmed) form of a whitespace-padded secret
Tested by: none for the no-break-glass and vendor-header risks

## Agents and the broker

<a id="aut-17"></a>**AUT-17** — The broker reaches agents only as kernel capability `credentialBroker@1` with tools
`credential_request` and `credential_ask`, never as a global tool, offered only to an agent holding at least one
administrator grant of named credentials (`agent_credential_grants`, PK `(agent_id, credential_id)`, no wildcard),
re-read on every call. Grant and revoke are audited `agent.credential_grant_change`, the grant row and its audit row
in one transaction (ADR 0481; a failed audit write answers 500, changes nothing, and the offer snapshot is refreshed
only after a commit); every broker decision
`credential.broker_use` (decision, principal, host, method, pathname, the compared agent id and the grant; never a
query string, body or secret). The agent's reach lists its granted credentials and hosts. Every call runs as
`user:<idaria_user_id>` of the account the turn speaks for: on a web account turn the session account; on a channel
turn only the account an administrator linked the identity to; an unlinked identity, a directory person without account,
an identity linked to a disabled account, or an HTTP turn whose user id a client may choose speaks for none, and
both tools then refuse `account_not_linked` (service credentials too); outside an agent turn `no_turn`. A principal
or agent in the tool input (`principal`, `user`, `userId`, `user_id`, `requester`, `owner`, `on_behalf_of`, `agent`,
`agentId`, `agent_id`) is refused `identity_from_turn`.
*Source: ADR 0290; ADR 0355; ADR 0394.*
Tested by: `test/credentialBrokerTools.test.ts` › is offered only to an agent holding a credential grant · refuses a credential not granted to this agent and names only the granted ones · carry the decision, never a query string or the secret · refuses a principal named in the input · refuses a turn that speaks for no account, before anything is looked up · refuses without an account and with an invalid validity · is the session account on a web turn · is the linked account on a channel turn and nothing for an unlinked one · is nothing for a channel identity linked to a disabled account · is the linked account on a minted channel identity too · is nothing for an HTTP turn without the session origin · refuses outside an agent turn
Tested by: `test/credentialBrokerPersonal.test.ts` › stops when the credential is revoked or the administrator detaches it from the agent · the agent comes from the turn: an input field cannot name another
Tested by: `test/agentCredentialGrants.pg.test.ts` › puts a grant once, lists it, and removes it
Tested by: `test/credentialBrokerSurfaces.test.ts` › grant, list and revoke a named credential, audited · a failed audit write answers 500, keeps the grants as they were and skips the refresh · registers both tools as write tools, lists granted hosts and posts a decision once

<a id="aut-18"></a>**AUT-18** — Gates: the administrator's agent grant decides which credentials the agent may name (an
ungranted or unknown name gets the same `not_granted`); the account's own grant, checked by the broker, decides the
call. A `personal` credential is served only under an active grant that belongs to the turn's account, is bound to
the agent the call runs as (stated by the kernel, matched exactly in the store and again in the broker), and was
given by the owner (`grant-not-by-owner` otherwise); an unbound grant never serves a `personal` credential; a
`service` credential keeps its unbound administrative grant and never takes a bound one. Broker results are untrusted
tool output on the ordinary tool-result path; the model sees status, `content-type`, `location`, `retry-after` and a
body capped at 32,000 characters; a dispatched request without a usable answer is `outcome_unknown`. Accepted: a
service credential must be granted to every account (a `group:` grant does not help); unlinked channel accounts cannot
use credentials; the grant binds an agent id, not what the agent is; a standing grant's revocation is not seen within
one request.
*Source: ADR 0355; ADR 0394; ADR 0290.*
Tested by: `test/credentialBrokerTools.test.ts` › needs the account's own credential grant on top of the agent grant · calls the broker as the turn account and returns status, content type and a scrubbed body only · caps the body the model sees · reports a dispatched request without an answer as outcome unknown, not as a refusal
Tested by: `test/credentialBrokerPersonal.test.ts` › another agent the administrator attached the credential to cannot use it · another person cannot use it through the same agent · a grant bound to no agent never serves a personal credential · the broker compares the binding itself · a service credential is unchanged · a grant the owner did not give is not honoured · delivers once the owner approved, with the secret stamped by the kernel
Tested by: `test/postgresCredentialStore.pg.test.ts` › activeGrant matches the agent binding exactly
Tested by: none for the accepted risks

## Asks

<a id="aut-19"></a>**AUT-19** — Asks (`/api/v1/admin/credential-asks`, session-gated): the caller is
`user:<idaria_user_id>` from the session only (no `sub` or `email` fallback; none → `401 auth.required`); a
client-supplied identity is refused `400 credential_ask.identity_from_session` (`requesterUserId`, `resolvedBy`,
`?owner`, `?requester`); every read is scoped to the session principal. The owner is derived from the credential; a
supplied `ownerUserId` only cross-checks (`400 credential_ask.owner_mismatch`); only a `personal` credential owned by
a `user` is askable (`not_askable`, `revoked`, `unknown_credential`), and only one the broker could serve
(`no_egress_declaration`, `declaration_not_by_owner`; the tool answers `ask_rejected:<reason>`, the HTTP route `400
credential_ask.create_failed`). An ask names an agent: the tool records the turn's agent; the HTTP create needs an
existing agent the credential is attached to (`400 credential_ask.agent_required`, `unknown_agent`,
`agent_not_granted`; `503 credential_ask.agents_unavailable`); every ask body names the agent (`agent_id`,
`agent_name`, `null` when the agent is gone or unreadable) so the owner decides knowing it. HTTP ask lifetime: default 24 h, at least 60 s, at most
7 days; tool purpose at most 500 characters, `valid_minutes` 1–1,440 (once, default 60) or 1–43,200 (standing).
*Source: ADR 0102; ADR 0394; ADR 0290.*
Tested by: `test/778RouteMounts.wiring.test.ts` › mounts the credential-asks router at /api/v1/admin/credential-asks behind requireAuth
Tested by: `test/credentialAskRoutes.test.ts` › every route answers 401 auth.required without a session · no sub/email fallback · rejects a client-supplied requesterUserId on create · rejects a client-supplied resolvedBy on approve and deny · rejects ?owner on /pending and ?requester on /mine · cancel only works for the session that made the ask · rejects an ownerUserId that is not the credential owner · the owner session approves — resolved_by is the session id and the grant is usable · a create names an existing agent — 400 agent_required / unknown_agent · create answers 503 agents_unavailable · a credential without its owner's declaration is refused at create (400 create_failed)
Tested by: `test/credentialAsks.test.ts` › a caller-supplied owner that is not the credential owner is rejected · a group-owned personal credential is not askable · unknown / service / revoked credentials reject with typed reasons · an ask names its agent; without one it is refused · rejects a personal credential the broker could not serve · a credential without its owner's declaration is not askable
Tested by: `test/postgresCredentialAskStore.pg.test.ts` › refuses an ask without an agent, and against a credential the broker could not serve
Tested by: none for the lifetime and tool limits

<a id="aut-20"></a>**AUT-20** — Approve and deny are owner-only (`403 credential_ask.forbidden`), with no administrator
override; unknown id `404 credential_ask.not_found`; not actionable `409 credential_ask.not_actionable`.
Askability is checked under `FOR SHARE` at create and again at approve; a credential that stopped qualifying, or an
ask without agent, closes the ask `expired` with no grant (route 409, nothing posted). Claim then act: one `UPDATE …
WHERE status = 'pending'` (and unexpired) with the grant in one transaction; the approval writes the agent onto the
grant and revokes an earlier active grant for the same person, credential and agent. The tool keeps one open ask per
person, credential and agent (per process). A new ask produces a `system` notice to the owner in their own messaging
channel (never `web`, `http`, `api`) linking the owner-only inbox (`/admin/credentials/asks?ask=<id>`), never carrying
the secret or the agent-written purpose; delivery is best effort. The requesting turn is answered "asked, pending";
the decision (approved or denied) is posted once to the requesting chat by `system`; a failed post never
turns a recorded decision into an error. Grants approved before the agent binding stay unusable for `personal`
credentials. Accepted: the same credential through two agents is asked twice; the one-open-ask lock is per process.
*Source: ADR 0102; ADR 0290; ADR 0394.*
Tested by: `test/credentialAskRoutes.test.ts` › THE exploit: a non-owner session cannot approve — 403 · a non-owner session cannot deny either · approve / deny on an unknown ask id answers 404 · approving an already-resolved ask returns 409 · approving after the credential was revoked answers 409, closes the ask as expired, mints no grant · the owner session approves — resolved_by is the session id and the grant is usable
Tested by: `test/postgresCredentialAskStore.pg.test.ts` › THE race: two concurrent approve() calls — exactly one wins · approve() after the credential was revoked closes the ask as expired · approve() on an ask past its TTL returns undefined · a new approval replaces the earlier grant of the same person, credential and agent · an ask from before the agent binding closes as expired on approval
Tested by: `test/postgresCredentialAskStoreFailure.test.ts` › approve rolls back and rejects when the SECOND write fails
Tested by: `test/credentialBrokerPersonal.test.ts` › a new approval replaces the earlier one · an approval for one agent leaves the grant of another agent alone · an ask through another agent is its own question to the owner · without a declaration the owner is not asked · an approval that came too late for the credential records no grant
Tested by: `test/credentialBrokerTools.test.ts` › creates one ask for parallel calls of one model message · creates a pending ask as the turn account, stores the reply target and notifies the owner once
Tested by: `test/credentialBrokerSurfaces.test.ts` › link to the owner inbox and never carry the agent-written purpose · notify the owner in the first reachable messaging channel, never web or api · report an unreachable owner and never throw · fires once per approve or deny that resolved an ask · word the decision plainly
Tested by: `test/credentialGrantAgentBindingMigration.pg.test.ts` › gives a pending ask its agent from the delivery row and leaves everything else unbound
Tested by: none for the per-process lock

<a id="aut-21"></a>**AUT-21** — A future surface that creates credentials must record the owner as `created_by`,
let a person store only their own personal credential, and check a declared host against the outbound rules before
storing; until it exists a usable personal credential comes only from an out-of-band insert with `created_by` = the
owner and a complete declaration. The admin routes offer revoke only.
*Source: ADR 0394.*
Tested by: none
