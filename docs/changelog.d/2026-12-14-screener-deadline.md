### Fixed — the security screener has a deadline (2026-12-14)

A security screener that never answered (a hung model call or screening proxy) held the turn
indefinitely, so the fail-open contract of AUT-9 never applied. `screenProvenance` now races the
screener against a deadline and yields `unscreenable` with the new cause `timeout`: the turn
runs with the untrusted marker and the miss is audited and counted (`byCause.timeout` on
`GET /api/admin/security/screening`). The HTTP screening proxy also aborts each request at the
same deadline: one deadline covers all of a payload's chunks and their body reads, no chunk starts
after it, and the outstanding request is aborted when the screening gives up; the model judge's
provider call is cancelled the same way. New env var
`IDARIA_SECURITY_SCREEN_TIMEOUT_MS` (default `15000`, read per turn; anything but a whole number
from 1 to 2147483647, the timer range, falls back to the default with a warning), documented in `kernel/.env.example`
and the handoff doc §10 (#2838).
