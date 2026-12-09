-- ── ADR-0430 — where a field-classification confirm came from ──
-- A `confirm` is a plain admin confirm unless it records otherwise:
--
--   * `plugin_declared`   — an admin took over the columns a plugin declares
--                           not personal (`ToolRegistrationOptions
--                           .nonPersonalFields`, `POST /declared/:pluginId/
--                           accept`). A later plugin version that no longer
--                           declares the column flags the field for review
--                           (`declaration_withdrawn`) instead of keeping or
--                           dropping the entry silently.
--   * `operator_override` — an admin released a field the classifier rates
--                           personal with an explicit override (audit action
--                           `privacy.field_override`).
--
-- NULL for every other decision, so existing rows keep their meaning.
-- Privacy posture unchanged: no column here holds a field value.
--
-- Idempotent: the schema CI gate applies every file twice.

ALTER TABLE privacy_field_candidates
  ADD COLUMN IF NOT EXISTS decision_basis TEXT;

ALTER TABLE privacy_field_candidates
  DROP CONSTRAINT IF EXISTS privacy_field_candidates_decision_basis_check;
ALTER TABLE privacy_field_candidates
  ADD CONSTRAINT privacy_field_candidates_decision_basis_check
  CHECK (decision_basis IS NULL OR decision_basis IN ('plugin_declared', 'operator_override'));
