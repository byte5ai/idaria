### Docs state what holds: ADRs record decisions, area specs hold the rules (2026-12-09)

ADR 0451: nothing in `docs/` is a proposal or a superseded text; proposals live in pull requests,
issues and discussions. `docs/adr/` keeps the decisions in force, short and without a status, and
a changed decision is edited in place with a "Changes" line. The rules, contracts and defaults that
move with the code live in one spec per area under `docs/areas/`. Every ADR number keeps resolving,
through the same file or `docs/adr/REDIRECTS.md`. Replaces the rule of 2026-11-25 that every topic
gets an ADR.

The migration in this pull request: of 370 records, 74 decisions stay as ADRs of at most 700 words
(31 records merged into them); 257 became numbered rules in 72 area spec files under `docs/areas/`
(18 areas, rule ids like `PRV-12`, each with its source record), 3 no longer hold, and 5 accepted
but unbuilt designs became issues. `docs/adr/REDIRECTS.md` names where each of the 296 removed
numbers went, with a permalink to its last text. Where the code and a record disagreed, the spec
states what the code does and links one of 183 deviation issues (#2772 to #2954). The topic map
moved to `docs/areas/README.md`; AGENTS.md ("ADR-Abgleich"), CLAUDE.md, `docs/README.md` and the PR
template's "ADR check" follow it. `middleware/test/adrIndexGuard.test.ts` now checks the index, the
budgets (ADR 700, spec 4,000 words), that no ADR names a code path or has a status, that every ADR
is linked from a spec, rule-id uniqueness, and that every redirect resolves.

ADRs 0453 (releases cut by hand by a code owner) and 0454 (one long-lived branch, a code owner's approval) arrived from #2749 in the old format and are rewritten to the short one. Their rules are DEP-6 and the new CIP-14. ADRs 0157 and 0158 are edited in place, each with a line under "Changes".
