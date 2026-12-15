# Deployment — rules (boot and the database check, the release lookup, the self-update control network)

<!-- Part 2 of the deployment spec; the parts are deployment.md and deployment-ops.md. Paths are relative to the
repository root. -->

**Code:** `kernel/src/platform/coreMigrations.ts`, `kernel/src/health/platformHealth.ts`,
`kernel/src/update/releaseLookup.ts`, `kernel/src/routes/adminUpdate.ts`, `docker-compose.update.yaml`,
`kernel/sidecars/updater/src/health.mjs`
**Decisions:** [ADR-0150](../adr/0150-compose-minimal-core-with-opt-in-overlays-and-prebuilt-images.md) the three-service core and overlays, [ADR-0156](../adr/0156-operator-triggered-self-update-through-an-isolated-updater.md) notify-only
self-update

## Boot and the database check

<a id="dep-19"></a>**DEP-19** — Boot waits for Postgres before it gives up. `runCoreMigrations` is the first database
contact; a transient connection error (`isTransientDbError`, the list `waitForPostgres` uses: `ENOTFOUND`,
`ECONNREFUSED`, `ETIMEDOUT`, `57P03`, …) is retried until 60 s have passed (checked after each failure, so the
last attempt can end later), pausing 0.5 s and doubling to at most 5 s, each
connect capped at 5 s (10 s with `IDARIA_DB_REQUIRE_SCRAM=1`), with one `[kernel] waiting for Postgres (…)` line per
attempt; then the error propagates and the process exits. Rejected credentials or a missing database fail on the
first attempt. Contention for the core-migration advisory lock has its own 60 s budget, which starts at the first
contention. The HTTP listener binds only at the end of `main()`, so nothing answers `/health` during the wait; the
database budget alone fits the Compose healthcheck's `start_period` of 90 s, a database wait followed by lock
contention can exceed it, and Fly's check restarts no machine.
*Source: #1386 (no ADR).*

<a id="dep-20"></a>**DEP-20** — `checks.database` on `GET /health` ([DEP-2](deployment.md#dep-2)) is `ok` (graph pool
live), `unreachable` (pool dead), `unknown` (a database is configured or the backend is Postgres, but there is no pool
to ask) or `none` (no database, the in-memory backend; not a fault), derived from `kg.pool` and whether `DATABASE_URL`
is set. It changes neither `status` nor the HTTP code.
*Source: ADR 0148.*

## The release lookup

<a id="dep-21"></a>**DEP-21** — The "newer release" check ([DEP-4](deployment.md#dep-4)) reads `IDARIA_RELEASE_REPO`
(default `byte5ai/idaria`) and sends `IDARIA_RELEASE_TOKEN`, when set, as a bearer token. A request times out after
8 s; a success is cached 30 minutes. A failed lookup never fails `GET /api/v1/admin/update/status`: it serves the last
good answer (`latest: null` before the first success since start) flagged `stale` with `error`, and is not retried
before a backoff of 1 minute doubling to 5 minutes, or, if longer, the wait GitHub names on a 403 or 429 (at most
1 hour): `retry-after`, else `x-ratelimit-reset` only with `x-ratelimit-remaining: 0`. `?refresh=true`
("Check now") skips cache and backoff.
*Source: ADR 0156.*

## The self-update control network

<a id="dep-22"></a>**DEP-22** — Only `docker-socket-proxy` (`tecnativa/docker-socket-proxy`, pinned) reaches the
Docker Engine: it alone mounts `/var/run/docker.sock`, read-only; every section flag of the pinned image is set
explicitly and only `CONTAINERS`, `IMAGES`, `NETWORKS`, `POST` and `PING` are `1` (`EVENTS`, `VERSION`, `EXEC`,
`VOLUMES` and the rest `0`); it publishes no port, has no `network_mode` and joins only `idaria-control`.
`idaria-control` is `internal: true`, `enable_ipv6: false` and `com.docker.network.bridge.inhibit_ipv4: 'true'` (no
host-side address, so the host cannot forward from another network into it). The updater is the only service on both
`idaria` and `idaria-control`; no application service or overlay sidecar joins `idaria-control`, and a later overlay
with Engine access keeps to the same rule. `NETWORKS=1` stays on because the updater attaches a recreated
container's further networks after stop and remove. The updater's health probe never follows a redirect: a 3xx counts
as not healthy, is noted once in the step trail, and its `Location` is never requested. Accepted by the owner: the
proxy has no authentication and is host root to whoever reaches it, so a compromised updater is host root; the
isolation was verified on stock dockerd and OrbStack, not on rootless Docker, Podman or Docker Desktop, and a host
firewall that rewrites Docker's chains can change it (`docs/upgrading.md` has the host check: an answer is `REACHABLE`;
`ENOTFOUND` by name and a timeout, `ECONNREFUSED`, `EHOSTUNREACH` or `ENETUNREACH` by address are `blocked`; anything
else is `INCONCLUSIVE`; `blocked` counts only after the updater reached the proxy by both). The Fly engine has no
proxy and no socket.
Tested by: `kernel/test/composeUpdateOverlay.test.ts` › the socket proxy is attached to the internal control network only · idaria-control, like every control network, is internal with no host-side address · across every docker-compose*.yaml only updater joins idaria-control besides the proxy · the Docker socket is mounted by the proxy only, read-only · the proxy publishes no host port · the proxy image is pinned and every flag that version knows is set explicitly
Tested by: `kernel/sidecars/updater/test/health.test.mjs` › keeps the gate closed and says why, once, in the step trail
*Source: ADR 0156.*
