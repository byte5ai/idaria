-- ── ADR-0420 — an operator process lets an agent write to directory people ──
-- A plugin asks with `permissions.direct_messages` in its manifest; the
-- operator answers on the plugin's consent surface
-- (`PUT …/runtime/installed/:id/grants`, key `direct_messages`) with a policy.
-- The kernel service `operatorDirectSend@1` reads that policy on every send.
--
-- `plugin_direct_message_grants`: one row per plugin, the policy as the
-- operator set it. The kernel validates it on write AND on read; a row it
-- cannot read as a valid policy grants nothing. `channel_types` is kept in a
-- column of its own because the ingest and the activation narrow it to what
-- the installed manifest still declares (a version that newly declares a
-- channel starts ungranted for it).
--
-- `operator_direct_sends`: the send log. One row per decided request of a
-- plugin that declares `direct_messages` and names a well-formed person, dry
-- runs included (`dry_run`). NEVER the message text: only a SHA-256 of the
-- idempotency key and one of the request (agent, channel, person, text) for
-- the conflict check.
--
-- A real send reserves its row BEFORE the channel is called (`sending`,
-- `key_held`), counted under a transaction-level advisory lock per plugin
-- (the pooler allows no session locks). `key_held` marks the rows that own
-- their idempotency key: a delivery, a send in flight and a send whose outcome
-- the kernel never learned (`outcome_unknown`: a crash or a channel that
-- threw), which is never sent again by itself. The partial unique index makes
-- a second send with the same key impossible, also under concurrency; a
-- deferred, refused or unreachable request keeps no key, so the same request
-- may be asked again. The limits count `key_held` rows.
-- Rows are deleted after 90 days and with the user purge of the person.
--
-- Idempotent: the schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS plugin_direct_message_grants (
  plugin_id     TEXT        PRIMARY KEY,
  channel_types TEXT[]      NOT NULL DEFAULT '{}',
  policy        JSONB       NOT NULL,
  granted_by    TEXT        NOT NULL,
  granted_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS operator_direct_sends (
  id                    UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
  plugin_id             TEXT        NOT NULL,
  agent_slug            TEXT        NOT NULL,
  channel_type          TEXT        NOT NULL,
  person_id             UUID        NOT NULL,
  decided_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  outcome               TEXT        NOT NULL
    CHECK (outcome IN ('sending', 'delivered', 'would_deliver', 'deferred', 'refused', 'unreachable')),
  code                  TEXT,
  message_id            TEXT,
  conversation_id       TEXT,
  correlation           JSONB,
  idempotency_key_hash  TEXT        NOT NULL,
  request_hash          TEXT        NOT NULL,
  dry_run               BOOLEAN     NOT NULL DEFAULT false,
  key_held              BOOLEAN     NOT NULL DEFAULT false
);

CREATE UNIQUE INDEX IF NOT EXISTS operator_direct_sends_key_idx
  ON operator_direct_sends (plugin_id, idempotency_key_hash)
  WHERE key_held;

CREATE INDEX IF NOT EXISTS operator_direct_sends_count_idx
  ON operator_direct_sends (plugin_id, decided_at)
  WHERE key_held;

CREATE INDEX IF NOT EXISTS operator_direct_sends_plugin_idx
  ON operator_direct_sends (plugin_id, decided_at DESC);

CREATE INDEX IF NOT EXISTS operator_direct_sends_person_idx
  ON operator_direct_sends (person_id);

CREATE INDEX IF NOT EXISTS operator_direct_sends_decided_idx
  ON operator_direct_sends (decided_at);

-- rollback: DROP TABLE operator_direct_sends; DROP TABLE plugin_direct_message_grants;
