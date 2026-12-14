### Fixed — the in-app issue reporter redacts the note, title and body (2026-12-14)

The issue reporter under `/api/v1/issues` ran its credential and PII redaction only on the diagnostics excerpt; the
administrator's note went to the model as typed, and the title and body were filed into the public repository with
only mention, reference and HTML defanging (#2816, BLD-15). `POST /preview` now redacts the note before the model sees
it, and `POST /create` runs the title and body through the same redaction (`sanitizeIssueTitle`/`sanitizeIssueBody`:
API keys, tokens, `key=`/`password=` values, e-mail addresses, IBANs, internal URLs, home paths) before defanging.
