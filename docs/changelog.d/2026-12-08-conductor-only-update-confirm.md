### Added — a dropped `conductor_only` flag waits for the operator on every path (ADR 0423) (2026-12-08)

The installed entry now records the `conductor_only` tools of the version an operator last ran
or confirmed (`conductor_only_tools` in `installed.json`). A version that declares fewer is not
activated: the activation is blocked with the new code `update_confirmation_required`, whichever
path changed the version (bundled reconcile at boot, an inactive or errored plugin). `POST
/api/v1/admin/runtime/installed/:id/confirm-update` records the new declaration, clears the
block and reactivates (409 `runtime.nothing_to_confirm` when nothing waits). Upload and Hub
install keep asking in the ingest (`removes_conductor_only`); confirming there records the new
declaration, so the activation after the swap starts. Entries written before this have no record
and are not compared. The operator UI shows the code as an activation error; a confirm button is
an idaria-admin follow-up.
