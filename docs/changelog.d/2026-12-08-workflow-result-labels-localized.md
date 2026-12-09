### Workflow result labels can carry several languages (ADR 0434)

Labels in a typed workflow action result (`workflowActionResult@1`: `summary[].label`,
`fields[].label`, `link.label`) may now be a locale map `{ en, de, … }` instead of a plain string
(plugin-api 1.132.0, ADR 0434 amending ADR 0417), so the run view can show a plugin's count
names in the reader's language once the operator UI resolves them (idaria-admin follow-up and pin
bump, which land before any plugin sends a map). A plain string stays valid. The kernel checks the map (required
`en`, language-tag keys of at most language, script and region, at most 16 locales, 120 characters per locale), rebuilds it from its
entries and stores it unchanged; an invalid map fails the step like any invalid result, and the
recorded problem never repeats a key or a label.
