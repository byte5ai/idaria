### Changed — persona skills are working modes, persona is personality (2026-12-11)

**Breaking.** The word "persona" is gone from the code (ADR 0460, ADR 0461), as a hard cut
without aliases. A skill an agent works by is a **working mode**: migration `0151` renames the
table `agent_persona_skills` to `agent_working_modes` with its indexes and constraints, the
operator routes end in `/working-modes`, the graph answers `agent.workingModeIds` and edges of
kind `working_mode`, and the archetype omission is `working_mode`. The settings that say how an
agent speaks are its **personality**: migration `0152` renames the column
`agent_identities.persona` to `personality`, and the identity route (`personality`,
`personality_baseline`), the facilitator contract (`personality.axes.*`,
`personality_axis_above_bound`, `personality_axis_below_bound`), agent templates and the
workforce plan (`personality`, `replace_personality_notes`, `personality_notes`) follow. A
plugin has no **identity**: the ingest codes are `package.identity_declared` and
`install.identity_declared`.

Every agent's system prompt changes once: the section tag is `<personality>` instead of
`<persona>`, and the kernel recompiles the stored prompts at its first start.

Old inputs are refused by name, never dropped: a manifest with `archetype.omits:
[persona_skill]` or a template key `persona` is rejected with the word to use, and a
`PUT …/identity` that still sends `persona` answers `400 identity_field_renamed` instead of
storing an identity without a personality. Audit rows written before keep their action names
(`agent.persona_skill_change`, `persona_updated`); new rows say `agent.working_mode_change`.

There is no rollback across `0151` and `0152`: an older image cannot read the renamed schema.
The Operator UI (`byte5ai/idaria-admin`), the facilitator plugin's acceptance matrix and
plugins that ship `agent_templates[].persona` have to follow; `docs/upgrading.md` lists every
route, field and export. No environment variable changes. A guard test
(`middleware/test/personaVocabularyGuard.test.ts`) keeps the word out. The schema CI's second
pass now skips `0006`, `0053`, `0059` and `0063`, which name the renamed column.
