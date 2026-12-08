-- ── ADR-0416 — the daily bound of `directoryPeople@1` ──
-- A plugin may ask about a bounded number of DISTINCT mail addresses per UTC
-- day (instance setting `directory_resolve_daily_limit` in platform_settings,
-- default 2000). One row per plugin, day and address; asking again about an
-- address the plugin already asked about that day adds nothing.
--
-- No address in clear: `address_hash` is SHA-256 over plugin id, day and the
-- normalised address, so rows cannot be joined across plugins or days. A
-- plugin's rows of earlier days are deleted on its next call
-- (`PgDirectoryResolveQuota.admit`); nothing outlives the following day of
-- use. Written under a transaction-scoped advisory lock per plugin.
--
-- Idempotent: the schema CI gate applies every file twice.

CREATE TABLE IF NOT EXISTS directory_resolve_quota (
  plugin_id    TEXT        NOT NULL,
  day          DATE        NOT NULL,
  address_hash TEXT        NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (plugin_id, day, address_hash)
);

-- rollback: DROP TABLE directory_resolve_quota;
