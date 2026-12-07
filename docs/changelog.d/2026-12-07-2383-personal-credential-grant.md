### Fixed — an approved credential ask can now be used (#2383, ADR-0394) (2026-12-07)

An owner could approve an agent's ask for a `personal` credential, the approval was recorded,
and the agent's next `credential_request` was still refused: the broker served `service`
credentials only, and nothing else read the grant. The broker now serves any credential that
carries an egress declaration. For a `personal` credential it does so only when the declaration
was set by its owner (`created_by` is the owner's user id), under a grant its owner gave, bound
to the agent that asked. An approval through one agent does not reach another agent an operator
attached the credential to, nor another person talking to the same agent.

- **Migration `0136_credential_grant_agent_binding.sql`:** `credential_asks.agent_id` and
  `credential_grants.agent_id` (text, no foreign key). Pending asks take their agent from the
  delivery row; they yield a grant only if their credential also carries its owner's
  declaration, otherwise the approval closes them as expired (409, nothing is posted to the
  asking conversation). Grants approved earlier keep no agent and stay unusable for a personal
  credential; the person asks again.
- **Asks name an agent.** `credential_ask` records the agent of the turn. `POST
  /api/v1/admin/credential-asks` requires `agentId` of an existing agent the credential is
  attached to (400 `credential_ask.agent_required` / `unknown_agent` / `agent_not_granted`, 503
  `agents_unavailable`). An ask against a credential the broker could not serve is refused and
  the owner is not asked (`no_egress_declaration`, `declaration_not_by_owner`). The tool keeps
  one open ask per person, credential and agent and refuses an `agent` field in its input.
- **One grant per person, credential and agent.** An approval revokes an earlier grant for the
  same three, so revoking the grant leaves none behind. Marking a one-time grant used now fails
  for a grant that was revoked or expired in the meantime.
- **Denial reasons.** `not-a-service-credential` is replaced by `no-egress-declaration`; new are
  `declaration-not-by-owner` and `grant-not-by-owner`.
- **Responses and audit.** The ask body carries `agent_id` and `agent_name`, the grant DTO
  `agent_id`. `credential.broker_use` rows carry `agentId` and `grantId`. The decision notice no
  longer says the permission is only recorded.
- **`@idaria/channel-sdk` 0.3.28:** `CredentialGrant.agentId`, `NewCredentialGrantInput.agentId`,
  an optional fourth argument of `CredentialStore.activeGrant` that matches the binding exactly,
  and `markGrantConsumed` refusing a revoked or expired grant.

No new environment variable. Follow-up in `byte5ai/idaria-admin`: show the agent and the
declared service next to an ask and the agent binding in the grant list (the routes deliver the
data); it has to land before a surface creates credentials (#778 S2). CI: `PG_TEST_FLOOR`
945 → 952 (seven Postgres tests).
