# Authentication and secrets — rules (credential broker: wire details and the agent tools)

<!-- Part 10 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `kernel/src/credentials` (`broker.ts`, `brokerOutbound.ts`, `brokerResponse.ts`, `credentialBrokerTools.ts`,
`credentialBrokerWiring.ts`, `agentCredentialGrants.ts`, `credentialAskNotices.ts`, `postgresCredentialAskStore.ts`),
`kernel/src/routes/adminCredentialGrants.ts`
**Decisions:** [ADR-0102](../adr/0102-credential-broker-stamps-secrets-and-owner-only-asks.md) credential keychain

## Broker wire details

<a id="aut-109"></a>**AUT-109** — Request side, beyond [AUT-14](auth-credentials.md#aut-14)–[AUT-16](auth-credentials.md#aut-16):
a caller header value with a character outside tab, 0x20–0x7E and 0x80–0xFF, or a non-string value, is dropped (undici's
own check); the `injectionKey` is dropped even when allow-listed, so exactly one value, the secret, goes out under it;
`accept-encoding` is not allow-listed. The checked, audited and sent path is one string, resolved as fetch will (an
absolute `new URL('https://' + host + path)`), before a `once` grant is consumed; an encoded slash (`%2F`) is not refused.
A declared prefix with a space, non-ASCII character or brace matches its percent-encoded wire form. A supplied `timeoutMs`
must be a positive integer ≤ 2,147,483,647 and a supplied `maxResponseBytes` a positive safe integer, else the
constructor throws `RangeError`; omitted (as in production wiring) they default to 20 s and 1 MiB.
The default fetch is plain `globalThis.fetch`, not the guarded outbound fetch: the host is administrator-declared and may
be an intranet host.
*Source: ADR 0102.*
Tested by: `test/credentialBrokerOutbound.test.ts` › drops a header whose value undici would refuse (${label}) and audits only its name · keeps a value with an inner tab or a Latin-1 character — both valid on the wire · drops a non-string value (an LLM-built header object is untyped at runtime) · buildOutboundRequest with an allow-listed injectionKey carries exactly one value, the secret
Tested by: `test/credentialBrokerEgressRequest.test.ts` › drops caller header values undici would refuse locally, so the request still leaves · refuses a ${method} with body ${JSON.stringify(body)} before the once grant is consumed · refuses a broker configured with ${JSON.stringify(bad, …)}
Tested by: `test/credentialBrokerWirePath.test.ts` › sends and audits exactly the wire path
Tested by: none for the `%2F` pass-through and the unguarded fetch

<a id="aut-110"></a>**AUT-110** — Response side: the scrub also covers the PHP `json_encode` form (`/` as `\/`, raw and
base64), the WHATWG query form (`'` as `%27`), a long enough `basic-password` segment on its own and the trimmed form of
a padded secret; after truncation the tail that could hold a cut secret prefix is dropped. Secrets under 8 characters
(`MIN_SCRUBBABLE_SECRET_LENGTH`) are never scrubbed, and the broker refuses them at use ([AUT-14](auth-credentials.md#aut-14)).
The `allow` audit event is emitted before dispatch; a dispatch that fails then emits `deny` with `upstream-timeout` or
`upstream-unreachable` (read the pair as "dispatch attempted, no usable answer": the secret may have left, or, e.g. on a DNS failure, not); the allow metric counts only a completed
dispatch. The audit write is not awaited: a failed write is logged and the request goes on, so either row can be missing. Denials carry no `cause`. Accepted: an upstream that decodes `%2F` and normalises again can be walked out of a
prefix with `..%2F`; JSON `\u` escapes, partial URL encodings, base64 of the password segment alone and hashes are not
scrubbed; upstream `set-cookie` passes the broker (the agent tool drops it); the fingerprint
(`sha256:` + 16 hex of an unsalted SHA-256) is unsalted.
*Source: ADR 0102.*
Tested by: `test/credentialBrokerResponse.test.ts` › scrubs the PHP json_encode form that escapes / as \\/ (raw and base64) · scrubs the WHATWG-URL form of a query-param secret (' as %27) · scrubs the basic-password segment on its own when it is long enough · does not add a trimmed form that falls below the floor · a secret straddling the cap leaves no prefix of any form at the tail
Tested by: `test/credentialBrokerEgress.test.ts` › a fetch error whose message and cause carry the URL is not propagated
Tested by: none for the allow-then-deny pair and the accepted gaps

## The agent tools

<a id="aut-111"></a>**AUT-111** — `CredentialBroker` is built only in `credentialBrokerWiring.ts` and is not a registry
service, so no plugin calls it outside an agent turn. `credential_request` and `credential_ask` are `modelDispatchOnly`
write tools: a plugin's `ctx.tools.invoke` is refused (`ToolInvokePermissionError`), a helper never receives them, a
Builder native grant resolves to nothing. Each call is the discretion system `credential:<name>` of the credential it
names (`kernelSystem` as a function of the input), so integration egress checks and read labels apply per credential;
without a declared readership the check is as strict as for an undeclared integration. The model sees only
`content-type`, `location`, `retry-after` of the upstream headers (`set-cookie` dropped) and the result takes the
ordinary tool-result path, interned by the Privacy Shield. Denials reach the model as `denied:<reason>` with a hint;
`upstream-timeout`/`upstream-unreachable` reach it as `{ status: 'outcome_unknown', note }` instead.
Accepted: the subscription-CLI loopback dispatcher runs only the scope-label check (`guardScopeLabelsAtTool`), not the
per-credential egress check. A CLI turn takes its account from the scope it was called in (`turnIdentityOf`): the web
chat and channel routes set none (both tools refuse `account_not_linked`); a CLI turn opened inside an in-process turn
(a consulted agent) carries that turn's account.
*Source: ADR 0290; ADR 0355.*
Tested by: `test/pluginContextToolsInvokeGrants.test.ts` › gets no tool that runs only as the agent's own tool call
Tested by: `test/discretion/registeredToolEffect2338.test.ts` › is checked as that system with its declared effect; a plain kernel tool belongs to none
Tested by: `test/credentialBrokerSurfaces.test.ts` › a Builder native grant of a model-dispatch-only tool resolves to nothing · registers both tools as write tools, lists granted hosts and posts a decision once
Tested by: `test/credentialBrokerTools.test.ts` › calls the broker as the turn account and returns status, content type and a scrubbed body only
Tested by: none for the CLI-path residual

<a id="aut-112"></a>**AUT-112** — Administrator agent grants, session-gated under `/api/v1/admin`: `GET
/agents/:slug/credential-grants` → `{ slug, capability: 'credentialBroker@1', grants: [{ credentialId, name, kind, host,
revoked, grantedBy, grantedAt }] }`; `PUT …/:credentialId` → 201 new, 200 existing, `409 credential_revoked`; `DELETE`
→ 204; `404 not_found` / `credential_not_found`, `400 invalid_credential_id` (an id outside `[A-Za-z0-9_-]{1,100}`; one that passes but is no uuid counts as unknown → 404),
`409 preview_draft_agent` for writes to a Builder preview agent, `503 management_layer_unavailable`. A change is audited
`agent.credential_grant_change` and refreshes the offer snapshot, which also reloads every 60 s; a failed audit write or
refresh is only logged, the change still succeeds; the call itself re-reads the grant. `credential.broker_use` rows have actor `system:credential-broker`, target `credential:<id>`, and at most 20
dropped header names of at most 64 characters.
*Source: ADR 0290.*
Tested by: `test/credentialBrokerSurfaces.test.ts` › grant, list and revoke a named credential, audited · 404 for an unknown agent or credential, 400 for a malformed id, 409 for a revoked credential
Tested by: `test/agentCredentialGrants.pg.test.ts` › puts a grant once, lists it, and removes it · refuses a malformed id with 22P02, which the route reads as unknown
Tested by: none for the preview-agent refusal and the audit caps

<a id="aut-113"></a>**AUT-113** — Ask timing and delivery: `valid_minutes` counts from the approval
(`requested_grant_valid_seconds`), capped by `requested_grant_expires_at`; a standing ask without it lasts until revoked.
The owner notice links `${PUBLIC_BASE_URL}/admin/credentials/asks?ask=<id>`; without `PUBLIC_BASE_URL` it names the
place in idaria instead. The reply target is one `credential_ask_deliveries` row per ask, handed out once
(read-and-delete) on approve or deny; an expired ask posts nothing; rows of asks no longer pending or expired are swept
hourly. An ask's owner is fixed at create and never updated; a non-uuid credential id is `unknown_credential`. Accepted:
a pending ask created with a client-chosen owner before the session rule is not closed by the approve-time re-check
(askability, not ownership, is re-checked).
*Source: ADR 0102; ADR 0290.*
Tested by: `test/credentialBrokerSurfaces.test.ts` › a quick approval ends the grant valid_minutes later, capped by the requested expiry · link to the owner inbox and never carry the agent-written purpose
Tested by: `test/agentCredentialGrants.pg.test.ts` › hands an ask delivery out exactly once · sweeps deliveries of asks that can no longer be decided
Tested by: none for the missing-`PUBLIC_BASE_URL` text and the non-uuid id
