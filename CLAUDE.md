# CLAUDE.md — idaria

The binding rules for every agent in this repo live in [`AGENTS.md`](AGENTS.md). This file
only makes Claude Code load them; it adds no rules of its own. Local, gitignored rules in
`CLAUDE.local.md` keep applying alongside it.

@AGENTS.md

Every request is reconciled first with the area spec in [`docs/areas/`](docs/areas/README.md)
and the ADRs it lists; the procedure is the section "ADR-Abgleich" in `AGENTS.md`.
