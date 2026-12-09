### Fixed — admin routes answer an unexpected error with its code and a neutral text (#2730, 2026-12-09)

When a database, store or vault call fails inside an admin route, the answer now carries the
route's stable code and a fixed text. Before, the error's own message went into the response
body. The cause stays in the server log, tagged with the route (and the plugin id where there
is one) and the code. The texts: "the data could not be read; try again later" for a failed
read, "the change could not be saved; try again later" where nothing of the change was kept,
"the change could not be completed; reload to see what was saved" where a later step (a
reactivation, a read-back) failed after the write went through, and "the request could not be
completed; try again later" for anything else. This covers the runtime config, audit-mode,
secrets and grants routes, the settings route, and the same catch-alls in the store, install,
registry install, providers, embedding and transcription provider, usage, vault status,
registry config, domains and update routes, all through one helper (`answerInternalError`),
following the config-change refusal of #2728. The codes are unchanged; the domains overview
gains the code `domains.read_failed` next to its `error` text. Diagnostics the operator acts on
(connection checks, reactivation, OAuth, options providers, dependent rebuilds) keep their own
texts.
