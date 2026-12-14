### Changed — area specs drop 59 accepted "Known deviation" links (2026-12-14)

The owner accepted the current behaviour behind 59 deviation issues (the code is equal to or stricter
than the old record), so their "Known deviation" links leave the area specs and the rules state the
behaviour as it is: DEP-4 names the optional `v` and the prerelease suffix, DEP-6 says there is no
path to a major, AGT-85 names both broad-reach audit actions, PLG-106 lists the extra errors that
fall back to the row estimate, MEM-13 calls the in-memory graph a dev/test backend, and FAC-20 notes
that readiness and roster checks send nothing. ADR 0424 names event firings among the runs without
an originator, and ADR 0083's lint rule covers production sources only. The stale links for the
already closed #2843 (AUT-36) and #2951 (CIP-7) go too. Code comments follow: the preview runtime
captures plugin routes for the smoke run, the dry-run resume comment cites CON-11, the kept object
key prefixes cite PLG-101, and the UI-preferences comments no longer name the retired Lume design.
PRV-18 (#2858), PRV-31 (#2865) and PLG-60 (#2800) keep their links: review found a helper
seam, a CLI history replay and a shadowed constant where the gap is still open, now named in the rule. `docs/design.md`
describes the admin UI's current design. No behaviour changes.
