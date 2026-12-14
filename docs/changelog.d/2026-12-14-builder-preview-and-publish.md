### Fixed — Builder preview status, force-shielded Builder turns, and install without review (2026-12-14)

The preview chat stream wrote its own `build_status: building` before every turn, also on a warm cache where nothing
was built, and its pipeline `failed` frame left out `buildN`; a preview pipeline that threw something other than a
pipeline error reported `reason: 'build_error'`, outside the stable set (#2818, BLD-23). The stream now says `building`
only when `warmPreview()` starts a build, the `failed` frame carries `buildN` (a tsc failure's pipeline error now names
its build), and the reason is `preview_failed`. A Builder agent turn on the API-key path ran under
`IDARIA_PRIVACY_FORCE_SHIELDED`, which only the preview chat and the CLI path refused (#2821, BLD-27): the turn is now
refused before anything is stored, on both paths, with `builder.privacy_shield_required`. `POST
/api/v1/builder/drafts/:id/install` accepted an install without a publish review and then published unbound to what the
administrator had seen (#2822, BLD-28): the review is now required (`400 builder.install_review_required`). The
Operator UI already sends it on every publish.
