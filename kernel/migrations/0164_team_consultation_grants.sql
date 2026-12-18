-- ── A team assignment stores the consultation settings it implies ───────────
-- A lead may ask its direct members because of the team edge alone. Until now
-- nothing of that was stored, so the consultation settings of both agents read
-- "off" for a team that worked. From here on, adding a member switches asking
-- on for the lead and being asked on for the member, and writes a grant
-- lead → member with the default terms. `via_team` marks that grant as the
-- team's own: it leaves with the edge, unless an administrator edited it,
-- which makes it a grant of its own (`via_team` false).
-- Idempotent: the schema CI gate applies every file twice.

ALTER TABLE agent_consultation_grants
  ADD COLUMN IF NOT EXISTS via_team BOOLEAN NOT NULL DEFAULT false;

-- The teams that exist: the same three writes, between live agents only. The
-- instance default agent as lead is left out: it asks nobody over a team.
UPDATE agents a
   SET may_consult = true, updated_at = now()
 WHERE a.deleted_at IS NULL
   AND NOT a.may_consult
   AND EXISTS (
     SELECT 1 FROM agent_team_members t
       JOIN agents m ON m.id = t.member_agent_id AND m.deleted_at IS NULL
      WHERE t.lead_agent_id = a.id)
   AND NOT EXISTS (
     SELECT 1 FROM agent_default_entries d
      WHERE d.agent_id = a.id AND d.principal IS NULL AND d.channel_type IS NULL);

UPDATE agents a
   SET consultable = true, updated_at = now()
 WHERE a.deleted_at IS NULL
   AND NOT a.consultable
   AND EXISTS (
     SELECT 1 FROM agent_team_members t
       JOIN agents l ON l.id = t.lead_agent_id AND l.deleted_at IS NULL
      WHERE t.member_agent_id = a.id
        AND NOT EXISTS (
          SELECT 1 FROM agent_default_entries d
           WHERE d.agent_id = l.id AND d.principal IS NULL AND d.channel_type IS NULL));

INSERT INTO agent_consultation_grants (from_agent_id, to_agent_id, created_by, via_team)
SELECT t.lead_agent_id, t.member_agent_id, 'migration:0164', true
  FROM agent_team_members t
  JOIN agents l ON l.id = t.lead_agent_id AND l.deleted_at IS NULL
  JOIN agents m ON m.id = t.member_agent_id AND m.deleted_at IS NULL
 WHERE NOT EXISTS (
   SELECT 1 FROM agent_default_entries d
    WHERE d.agent_id = l.id AND d.principal IS NULL AND d.channel_type IS NULL)
ON CONFLICT (from_agent_id, to_agent_id) DO NOTHING;
