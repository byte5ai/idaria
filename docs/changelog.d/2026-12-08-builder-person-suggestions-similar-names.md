### Fixed — the workflow builder finds a person under a misspelt name and asks (2026-12-08)

Live finding: an operator asked the builder to escalate to "Henrike Quasst"; the directory knows
"Henrike Quast". The builder proposed the matching template and the name was lost, because a
template proposal dropped people slots entirely, and a misspelt surname found nobody in the
directory anyway. The builder now passes a named person on in `templateProposals[].people`
(the name as written; the people slot stays unmapped, ADR 0252), the kernel looks it up like a
name in a human step, and when the whole name finds nobody it searches each name part and
keeps the directory entries close to the whole name, marked `similar`. The turn answers with
`templatePersonSuggestions` and, for a name with only similar or no matches, a question in the
reply ("Meinst du „Henrike Quast“?"). Nothing is applied without the operator's choice. The
turn route accepts an optional `locale` for that sentence. No migration, no new environment
variable.
