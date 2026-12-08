### Fixed — the workflow builder finds a person under a misspelt name and asks (2026-12-08)

Live finding (names here fictional): an operator asked the builder to escalate to "Henrike Quasst"; the directory knows
"Henrike Quast". The builder proposed the matching template and the name was lost, because a
template proposal dropped people slots entirely, and a misspelt surname found nobody in the
directory anyway. The model now names a person for a template's people slot in
`templateProposals[].people`; the kernel checks the name and returns it as `personNames` (the
slot stays unmapped, ADR 0252), looks it up like a name in a human step, and when the whole
name finds nobody it searches up to three name parts and keeps the directory entries close to
the whole name (per word, in any order), marked `similar`. The turn answers with
`templatePersonSuggestions` and, for a name with only similar or no matches, `personQuestions`
("Meinst du „Henrike Quast“?") for the UI — not in the reply, which goes back to the model with
the history. Each query is searched once per turn and counts against the operator's `/people`
rate limit. Nothing is applied without the operator's choice. The turn route accepts an optional
`locale` for the question. No migration, no new environment variable.

The same change replaces a real employee's name in code comments, a builder prompt example and test
fixtures with fictional ones; `@idaria/channel-sdk` 0.3.30 carries the corrected comments (no type
or behaviour change).
