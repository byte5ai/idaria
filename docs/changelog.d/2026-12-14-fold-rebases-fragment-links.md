### The changelog fold keeps fragment links working

A fragment's relative links start in `docs/changelog.d/`, so a folded `](../adr/…)` pointed one directory above
`docs/`. `generate-changelog.mjs fold` now drops one `../` from each relative link it moves, and the six broken ADR
links of the 2026-12-14 fold are corrected.
