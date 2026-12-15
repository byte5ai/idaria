### Removed — feature specs, spec-kit scaffolding and dead root files (2026-12-15)

The folder `specs/` (ten feature specs), the spec-kit scaffolding `.specify/` with its constitution, and the template
`script/setup` are gone. The rules had already moved into the area specs (ADR 0451); the feature specs had gone stale,
mixed normative text with handoff notes, and the constitution had drifted while still binding as written. ADR 0157 now
records worktrees, squash-merged pull requests and rules in the area specs, with the spec-driven workflow moved to its
considered options; CIP-7 and DOC-23 change with it, and the glossary is the only source of its definitions. Their last
version is at commit `368dcb24`; a path `specs/…` in a code comment, an applied migration or a changelog names the file
there. The one feature-spec file a test reads, the plugin UI vocabulary, moved to `docs/plugin-ui-vocabulary.md`. The
hook is activated with `git config core.hooksPath .hooks`. Also removed: the empty root `package-lock.json` (a stub
named `odoo-bot` with no `package.json`), `scripts/upload-skill.sh` (it packed a `skills/` folder that no longer
exists) and `scripts/landing-metrics.mjs` (measured the merge queue that ADR 0437 switched off).
