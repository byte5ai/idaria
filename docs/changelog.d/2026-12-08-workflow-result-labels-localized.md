### Workflow result labels can carry several languages (ADR 0434)

Labels in a typed workflow action result (`workflowActionResult@1`: `summary[].label`,
`fields[].label`, `link.label`) may now be a locale map `{ en, de, … }` instead of a plain string
(plugin-api 1.132.0, ADR 0434 amending ADR 0417), so the English run view no longer shows a
plugin's German count names. A plain string stays valid. The kernel checks the map (required
`en`, language-tag keys, at most 16 locales, 120 characters per locale), rebuilds it from its
entries and stores it unchanged; an invalid map fails the step like any invalid result, and the
recorded problem never repeats a key or a label.
