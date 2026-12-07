-- ── #2383 / ADR-0394 — a grant from an approved ask is bound to the asking agent ──
--
--   credential_asks.agent_id     the agent the ask was made through
--                                (`credential_ask`) or names (HTTP create).
--                                The owner decides about this person using
--                                the credential through this agent.
--
--   credential_grants.agent_id   the one agent the grant may be used through.
--                                Written by the approval from the ask. NULL
--                                means "bound to no agent": the broker accepts
--                                such a grant only for a `service` credential,
--                                never for a `personal` one.
--
-- TEXT without a foreign key, on purpose. `credential_asks.grant_id` points
-- at the grant without ON DELETE, so a cascade from `agents` would block
-- deleting an agent, and SET NULL would turn a bound grant into an unbound
-- one. A grant that names a deleted agent matches no caller; the row stays
-- for the audit trail. (An agent id is a UUID and is not reused.)
--
-- Grants approved before this migration keep agent_id NULL and stay unusable
-- for a `personal` credential, as they were: their agent is not recorded
-- anywhere (the delivery row is deleted when the owner decides). The person
-- asks again.
--
-- Idempotent (the CI schema job applies everything twice).

ALTER TABLE credential_asks
  ADD COLUMN IF NOT EXISTS agent_id TEXT
    CHECK (agent_id IS NULL OR length(trim(agent_id)) > 0);

ALTER TABLE credential_grants
  ADD COLUMN IF NOT EXISTS agent_id TEXT
    CHECK (agent_id IS NULL OR length(trim(agent_id)) > 0);

-- A still-pending ask made through an agent has its delivery row (0125); take
-- the agent from there so the owner's approval yields a usable grant. A
-- pending ask without one names no agent and closes as `expired` on approval.
UPDATE credential_asks a
   SET agent_id = d.agent_id::text
  FROM credential_ask_deliveries d
 WHERE d.ask_id = a.id
   AND a.agent_id IS NULL
   AND a.status = 'pending';

-- rollback: ALTER TABLE credential_grants DROP COLUMN agent_id;
--           ALTER TABLE credential_asks DROP COLUMN agent_id;
