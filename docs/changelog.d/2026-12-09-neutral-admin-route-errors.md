### Fixed — admin routes answer an unexpected error with its code and a neutral text (#2730, 2026-12-09)

When a database, store or vault call fails inside an admin route, the answer now carries the
route's stable code and a fixed text ("the data could not be read; try again later", "the
change could not be saved; try again later" or "the request could not be completed; try again
later"). Before, the error's own message went into the response body. The cause stays in the
server log, tagged with the route and the code. This covers the runtime config, audit-mode and
secrets routes, the settings route, and the same catch-alls in the store, install, providers,
usage, vault status, registry config, transcription provider and update routes, all through
one helper (`answerInternalError`), following the config-change refusal of #2728. The codes
are unchanged. Diagnostics the operator acts on (connection checks, reactivation, OAuth,
options providers, dependent rebuilds) keep their own texts.
