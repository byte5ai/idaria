### Fixed — a team lead reads the member's server-rendered answer (#2598, ADR-0432) (2026-12-08)

When a team member answered through the Privacy Shield render (`v4_render_answer`), the lead's
model got only the closing line the member's model wrote after the render ("the values are in
the table above"), never the table or the sentence with the values that the person saw. The
built-in privacy guard (0.17.0) now reports the render's model view with every rendered answer
(`PrivacyRenderedAnswer.modelText`, plugin-api 1.136.0): the same answer with `safe-cleartext`
cells as rendered and every `sensitive-masked` cell as `[masked]`. A consultation run hands that
model view to the broker as its readable wording; the surrogate check and the lead's detectors of
ADR-0387 run over it as before. A rendered failure or a shield without the field keeps the closing
line. Outside a team the same text is the `redacted` view: the consulting agent and the people of
that conversation now see the masked table instead of the closing line. A member on the
subscription CLI is unchanged. No migration, no new environment variable.
