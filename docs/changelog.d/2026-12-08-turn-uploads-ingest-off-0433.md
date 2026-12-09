### Added — a plugin can require that its files stay from the model (ADR 0433) (2026-12-08)

`permissions.turn_uploads.requires_upload_ingest_off: true` (`@idaria/plugin-api` 1.138.0): such a
plugin reads uploads through `turnUploads@1` only in turns of an agent with `upload_ingest: off`.
Otherwise `read` and `release` answer the new reason `model_ingest_on` (decided with the value the
turn recorded when its message arrived, before `not_found`) and `list` is empty, so an agent
switched back to `on` stops passing receipts on instead of sending them to a model as well. A
value that is not a boolean drops the declaration; a version that drops the requirement needs the
update confirmation (`adds_turn_uploads`).
