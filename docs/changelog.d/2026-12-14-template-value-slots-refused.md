### Fixed — templates with value slots are refused until value slots exist (2026-12-14)

Template value slots (CON-37, ADR 0416) exist only as declaration types: nothing substitutes a `slot:value:<key>` token
yet, so a manifest that used one would have instantiated a workflow with the raw token in it (#2892).
`checkTemplateManifest` now refuses a manifest that declares `slots.values` or names a `slot:value:` token anywhere in
its graph, with the new validation code `template_value_slots_unsupported`. Plugin template registration, the template
routes and store and the bundled catalogs all run that check. No bundled template uses value slots. Building the feature
stays backlog.
