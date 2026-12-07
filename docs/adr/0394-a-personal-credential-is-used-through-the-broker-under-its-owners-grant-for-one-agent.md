# 0394 — A personal credential is used through the broker, under the grant its owner approved for one agent

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** owner decision (Marcel Wege, 2026-12-07) on the direction; idaria
  maintainers for the rules below, written while implementing
  [#2383](https://github.com/byte5ai/idaria/issues/2383) (issue sweep 5, cluster S5-02).
- **Supersedes:** in part [ADR-0102](0102-credential-broker-stamps-secrets-and-owner-only-asks.md)
  (the broker serves `service` credentials only; a `personal` credential has no egress
  declaration; a grant names a principal and nothing else) and in part
  [ADR-0355](0355-credential-broker-tools-run-as-the-turns-account.md) (the account's grant
  alone decides a call: for a `personal` credential the grant must also be bound to the
  calling agent).

## Context and Problem Statement

ADR-0102 gave the keychain two kinds of credential. A `service` credential carries an egress
declaration and is reached through the broker, which stamps the secret onto the request. A
`personal` credential belongs to one person, who is asked; an approved ask creates a
`CredentialGrant` for the requester. ADR-0290 and ADR-0355 made both reachable for agents
(`credential_request`, `credential_ask`).

The two halves never met. The broker refused every `personal` credential
(`not-a-service-credential`), and nothing else reads a grant. So an owner could approve an
ask, the approval was recorded, and the agent's next request was refused all the same
(#2383). ADR-0355 lists this as an accepted gap.

What does an approved ask allow, and through which path is the credential then used?

## Decision Drivers

- The secret never reaches the caller (ADR-0102); a second consumer beside the broker would
  be a second place that has to guarantee that.
- The person who owns a credential decides about it; nobody else, an admin included
  (ADR-0102, ADR-0360). That covers where the secret may be sent, not only who may use it.
- An approval must mean what the owner saw when deciding: this person, through this agent.
- Least privilege (ADR-0016): attaching a credential to another agent must not widen a
  permission its owner already gave.
- An approval that cannot be used is worse than a refusal: it tells the owner and the
  requester something that is not true.

## Considered Options

- **A — The broker serves a `personal` credential that carries its owner's egress
  declaration, under an owner-approved grant bound to the asking agent.**
- **B — Roll back: an ask creates no grant.** `credential_ask` is removed or only records
  the owner's answer; personal credentials stay unusable for agents.
- **C — The broker serves a `personal` credential under any active grant of the account,**
  through whichever agent an operator attached the credential to.
- **D — A separate consumer for personal credentials** (for example handing the secret to a
  plugin tool that needs it).

## Decision Outcome

Chosen option: **A** (owner decision 2026-12-07), because it keeps one place that ever sees
a secret, and makes the owner's approval cover exactly the pairing the owner was shown: one
person, through one agent, to the service the owner declared.

- **The declaration decides, not the kind.** The broker serves a credential that carries an
  egress declaration (`host`, `injectionScheme`, `allowedMethods`, `pathPrefixes`) and
  refuses one that carries none with `no-egress-declaration`, whatever its kind. Host,
  method, path, stamping, scrubbing and the `once` gate of ADR-0102 apply unchanged.
- **A personal credential's declaration is its owner's.** A credential is written once and
  never updated, so the declaration was set by whoever created the credential. The broker
  serves a `personal` credential only when `createdBy` is the owning user's id
  (`declaration-not-by-owner` otherwise). A surface that creates credentials therefore lets
  a person store their own personal credential, and nobody store one for somebody else.
- **An ask names an agent, and its grant is bound to that agent.** `credential_ask` records
  the agent of the turn; the HTTP create takes a required `agentId` of an existing agent
  the credential is attached to (`400 credential_ask.agent_required`,
  `credential_ask.unknown_agent`, `credential_ask.agent_not_granted`). The approval writes
  that agent onto the grant (`credential_grants.agent_id`, migration 0136). Every ask body
  names the agent (`agent_id`, `agent_name`), so the owner decides knowing it.
- **One grant per person, credential and agent.** An approval revokes an earlier grant for
  the same three in the same step, so there is one grant to look at and one to revoke. The
  `credential_ask` tool also keeps a single open ask per person, credential and agent.
- **The broker checks the binding and the giver.** A `personal` credential is served only
  under an active grant that (1) belongs to the account the turn speaks for (ADR-0355),
  (2) is bound to the agent the call runs as, stated by the kernel from the turn and never by
  the model, and (3) was given by the credential's owner (`grantedBy`,
  `grant-not-by-owner` otherwise). The binding is matched exactly, in the store and again
  in the broker: a grant bound to one agent is never used for another, and a grant bound to
  no agent never serves a `personal` credential. A `service` credential keeps its
  administratively issued grant, bound to no agent.
- **The operator's agent grant stays the first gate.** `agent_credential_grants` (ADR-0355)
  still decides which credentials an agent may name at all. Three gates for a personal
  credential: the operator attached it to the agent, the owner approved this person through
  this agent, the request fits the owner's declaration.
- **Askable means usable.** An ask is accepted only against a credential the broker could
  serve (declaration present, set by the owner); otherwise it is refused with
  `no_egress_declaration` or `declaration_not_by_owner` and the owner is not asked. The same
  check runs again at approval, where a credential that stopped qualifying, or an ask that
  names no agent, closes the ask as `expired` without a grant (the route answers `409`, and
  nothing is posted to the asking conversation). An approval never records a grant for a
  credential without its owner's declaration. A declaration that is present but malformed is
  still refused at use (`invalid-broker-declaration`).
- **The last gate sees a revocation.** Marking a `once` grant used fails for a grant that
  was revoked or has expired in the meantime, so a revocation that lands after the grant was
  read still stops that use.
- **The audit names the pairing.** A broker decision records the agent id the binding was
  compared with and the grant it rests on, beside the principal.
- **Nothing is activated in retrospect.** Grants approved before this record name no agent
  and stay unusable for a `personal` credential; the person asks again. Asks still pending at
  the migration take their agent from the delivery row of ADR-0290 where one exists; they
  yield a grant only if their credential also carries its owner's declaration.
- **Requirements for the surface that creates credentials (#778 S2).** It records the
  owner's user id as `created_by`, lets nobody store a personal credential for somebody
  else, and checks a declared host against the outbound rules of
  [ADR-0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md) before storing
  it: with this record the author of a declaration is a person, no longer only an operator.

### Consequences

- 🟢 **Good:** `credential_ask` → approval → `credential_request` works end to end; an
  approval is no longer a record without effect.
- 🟢 **Good:** One consumer of secrets. Every guarantee of ADR-0102 (stamping, declared
  host, scrub, audit, fail-closed denials) holds for personal credentials without new code.
- 🟢 **Good:** Attaching the credential to a second agent, or a second person talking to the
  same agent, does not reach a permission the owner gave for one pairing.
- 🔴 **Bad:** A person who wants the same credential through two agents asks twice, and the
  owner answers twice.
- 🔴 **Bad:** No surface creates credentials yet (#778 S2). Until it exists, a usable
  personal credential can only come from an out-of-band insert that follows the rules above
  (`created_by` = the owner's user id, a complete declaration).
- 🔴 **Bad:** The denial reason `not-a-service-credential` is gone; metrics and audit rows
  written before this record keep the old string.
- 🔴 **Bad:** An owner who has left still blocks their credential, as ADR-0102 and ADR-0360
  accept. Break-glass stays a follow-up.
- 🔴 **Bad (accepted):** The grant is bound to an agent's id, not to what the agent is. An
  operator who changes the agent's instructions or tools after the approval changes what acts
  under it, within the owner's declaration. The owner can revoke; grants do not expire on a
  configuration change.
- 🔴 **Bad (accepted):** Between reading a standing grant and sending the request, a
  revocation is not seen for that one request (a few store round-trips). A `once` grant has
  no such window.
- ⚪ **Neutral:** `agent_id` on asks and grants is text without a foreign key. A grant that
  names a deleted agent matches no caller and stays for the audit trail; a cascade would
  either block deleting an agent or turn a bound grant into an unbound one.
- ⚪ **Neutral:** The routes carry `agent_id` and `agent_name`; the ask inbox of the operator
  UI (`byte5ai/idaria-admin`) does not show them yet. Until it does, an owner sees the agent
  in the chat notice of an agent's ask but not in the inbox. Showing the agent and the
  declared service there, and the binding in the grant list, has to land before a surface
  creates credentials (#778 S2); until then no usable personal credential exists on an
  instance.

## Pros and Cons of the Options

### A — Broker serves it under an agent-bound, owner-approved grant

- 🟢 Reuses the one audited egress path; the model still never holds the secret.
- 🟢 The owner's approval covers exactly what the notice names.
- 🔴 One more column on two tables and one more rule in the broker.

### B — Roll back, asks create no grant

- 🟢 Least code; removes the misleading approval.
- 🔴 Gives up the reason personal credentials exist in the keychain: an agent acting with a
  person's own token under that person's consent.
- 🔴 Leaves `credential_ask`, the owner notice and the ask inbox without a purpose.

### C — Any active grant of the account, through any attached agent

- 🟢 Smallest change to the broker (drop the kind check).
- 🔴 An operator attaching the credential to another agent widens what the owner approved,
  without the owner.
- 🔴 The owner notice names an agent that the permission would not be limited to.

### D — A separate consumer

- 🟢 Could serve protocols the broker's HTTP stamping does not cover.
- 🔴 The secret leaves the broker; every guarantee of ADR-0102 has to be rebuilt and proven a
  second time. Nothing asks for such a protocol today.

## More Information

- Issue: [#2383](https://github.com/byte5ai/idaria/issues/2383); epic
  [#778](https://github.com/byte5ai/idaria/issues/778).
- Code: `middleware/src/credentials/brokerEligibility.ts`, `broker.ts`, `asks.ts`,
  `postgresCredentialAskStore.ts`, `postgresCredentialStore.ts`, `credentialBrokerTools.ts`,
  `middleware/src/routes/credentialAsks.ts`,
  `middleware/packages/harness-channel-sdk/src/credentials.ts`,
  `middleware/migrations/0136_credential_grant_agent_binding.sql`.
- Tests: `middleware/test/credentialBrokerPersonal.test.ts` (end to end),
  `credentialAsks.test.ts`, `credentialAskRoutes.test.ts`,
  `postgresCredentialAskStore.pg.test.ts`, `postgresCredentialStore.pg.test.ts`.
- Docs: `docs/security-architecture.md` §10c, §10n; `docs/middleware-agent-handoff.md` §3.
- Related: [ADR-0016](0016-least-privilege-and-the-agent-envelope.md),
  [ADR-0102](0102-credential-broker-stamps-secrets-and-owner-only-asks.md),
  [ADR-0290](0290-credential-broker-reaches-agents-only-as-a-granted-capability.md),
  [ADR-0355](0355-credential-broker-tools-run-as-the-turns-account.md),
  [ADR-0360](0360-keychain-admin-surface-owner-revokes-personal-operators-see-metadata.md).
