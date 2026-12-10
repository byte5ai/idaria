### Docs state what holds: ADRs record decisions, area specs hold the rules (2026-12-09)

ADR 0451: nothing in `docs/` is a proposal or a superseded text; proposals live in pull requests,
issues and discussions. `docs/adr/` keeps the decisions in force, short and without a status, and
a changed decision is edited in place with a "Changes" line. The rules, contracts and defaults that
move with the code live in one spec per area under `docs/areas/`. Every ADR number keeps resolving,
through the same file or `docs/adr/REDIRECTS.md`. Replaces the rule of 2026-11-25 that every topic
gets an ADR.
