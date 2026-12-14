### Fixed — `/health` no longer asks for a restart when the database is only unreachable (2026-12-14)

When Postgres was down, `GET /health` answered `503` and led `kg.warnings` with "restart the instance", although the
shared pg pool reconnects on the next query and `/health` is back to `200` about a second after the database returns
(#3005). The probe mapped every failure to `dead` and the snapshot builder gave all of them the same advice. The probe
now marks the one case that does need a restart, a pool that was ended (pg-pool's `ending`/`ended` flags or its
`Cannot use a pool after calling end on the pool` error, #665); only that warning still ends in "restart the instance".
For a failure the probe identifies as transient the warning says that the database did not answer and that the kernel
reconnects by itself: the probe's own timeout, a network error (`ECONNREFUSED`, `ENOTFOUND`, `EAI_AGAIN`, `ETIMEDOUT`,
`ECONNRESET`, `EHOSTUNREACH`, `ENETUNREACH`) and Postgres starting up or shutting down (SQLSTATE `57P01`, `57P02`,
`57P03`), read from the error's `code`. Every other error, such as rejected credentials (`28P01`) or a missing database
(`3D000`), gets a third wording that promises neither a restart nor self-recovery and says to check the database and its
connection settings, because waiting repairs neither. Unchanged: the `503`, `kg.pool: 'dead'` and the body's fields, so the updater's health gate and
anything matching on `dead` see no difference; a monitoring rule that matched the text "restart the instance" now fires
only for an ended pool. Rule DEP-2 (`docs/areas/deployment.md`) records the distinction.
