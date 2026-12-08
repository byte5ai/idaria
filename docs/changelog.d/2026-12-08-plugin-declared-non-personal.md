### Added — plugins propose non-personal result columns; operators take them over or override a personal rating (#2588, ADR 0430) (2026-12-08)

A plugin tool can now declare result columns it vouches for as structural, not personal
(`ToolRegistrationOptions.nonPersonalFields`, plugin-api 1.127.0) — status and refusal codes,
operation names, technical host names. The declaration is a proposal: the Privacy Shield never
reads it, so a declared column stays masked until an admin acts. The field-classification page
marks declared fields and lists each declaring plugin (`GET /admin/privacy/field-classification/declared`);
`POST …/declared/:pluginId/accept` takes a plugin's declaration over as one undoable bulk batch
(only fields the classifier rates `suggested` or `needs_clarification`). A field rated `personal`
is released only one by one with an explicit override (`POST …/:id/decision` with
`override: true`), audited as `privacy.field_override`. When a later plugin version stops
declaring a column that was taken over, the entry stays and the field is flagged
`declaration_withdrawn` for the admin to acknowledge or revert. Migration
`0146_privacy_field_decision_basis` adds `privacy_field_candidates.decision_basis`
(`plugin_declared` / `operator_override`, NULL otherwise). No new environment variable.
The operator UI (byte5ai/idaria-admin#68) is pinned in `admin-ui.json` at `e28c9378`.
