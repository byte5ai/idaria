### Fixed — plugin refusals answer with the right code (2026-12-14)

Four plugin-platform answers now say what happened. A profile-bundle import whose vendored
plugin the ingest refuses answers that refusal's own 409/413/422 with `code`, `message`,
`params` and `details`, like every other ingest door, plus `bundle_pin` naming the refused plugin, instead of 502
`bundle.vendored_install_failed`; the bundle's version pin still counts as `allowDowngrade`
(PLG-20, #2790). `adminDirectSend` answers `unavailable` instead of `not_granted` when the
kernel runs without Postgres (PLG-84, #2804). An install whose activation failed while only MCP
tool grants are missing is `installed_activation_failed`, not `installed_missing_permissions`,
because granting the tools would not bring the plugin up (PLG-89, #2808). A person purge whose
plugin layer hits a deadlock Postgres broke (SQLSTATE 40P01) answers `409 plugin_data_busy`
instead of 500, like a lock timeout (PLG-113, #2812).
