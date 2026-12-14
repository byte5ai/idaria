# Upgrade and migration guide

How to move an idaria deployment from one version to the next.
[`CHANGELOG.md`](CHANGELOG.md) and the GitHub Release notes record *what*
changed (entries not folded yet sit in [`changelog.d/`](changelog.d/README.md));
this guide covers *how
to migrate*: renamed environment variables, schema changes, removed config
keys, and shifts in the plugin API.

> **Pre-1.0 caveat.** idaria is in public preview. Database schemas and
> internal surfaces may break between minor versions until `1.0.0`. SQL
> migrations themselves are applied automatically at boot (each subsystem runs
> its own forward-only series), so the hand-rolled part of an upgrade is the
> rest: renamed environment variables, removed config keys, and plugin-API
> shifts. They are also forward-only — downgrading an image does not undo a
> migration. Read the section for your target version before pulling a new
> image, and back up the volume first.

## General upgrade steps

1. Read the section for your target version below, plus the
   [`CHANGELOG.md`](CHANGELOG.md) entries (or GitHub Release notes) since your
   current one.
2. Back up your Postgres volume, your `VAULT_KEY` and your
   `CREDENTIAL_KEYCHAIN_KEY`.
3. Pull the new image. Pin a release with `IDARIA_VERSION`, see the
   [README quickstart](../README.md#quickstart).
4. Restart with `docker compose up -d`. If you run overlays, pass the same
   `-f` files you start the stack with; a plain `up` leaves their services
   running as they were, and recreates `middleware` from `docker-compose.yaml`
   alone, without any overlay's environment (embeddings, storage, diagrams,
   PII detector, skillspector, updater). To make the plain command safe, list
   your files once in the project-root `.env`, for example
   `COMPOSE_FILE=docker-compose.yaml:docker-compose.embeddings.yaml`.
   Compose then reads them on every call.
5. Verify the admin UI comes up and an existing agent run still works.

## Updating from the Operator UI

**Admin → Update** reports the version this instance is running and whether a
newer release exists. What it can *do* from there depends on which optional
pieces are deployed.

The release check asks the GitHub API and caches a successful answer for 30
minutes. A failed check is cached too: the middleware waits 1 minute before it
asks again, doubling up to 5 minutes, or as long as a rate-limited GitHub asks
for (`retry-after`, `x-ratelimit-reset`). **Check now** skips the wait. While no
release is known, the page says so instead of reporting the instance as up to
date. Behind a NAT shared with other GitHub users, set `IDARIA_RELEASE_TOKEN` (a
read-only PAT) to get the authenticated rate limit. `IDARIA_RELEASE_REPO` points
the check at a fork.

| Deployment | Admin → Update can |
|---|---|
| default stack | show the running version and flag a newer release (notify-only) |
| + Postgres (the default compose stack has it) | additionally keep an audit trail of update requests |
| + `docker-compose.update.yaml` | additionally apply a version bump |

### Enabling one-click updates

The executor is **opt-in**, because replacing running containers requires
Docker Engine access, which is host-root-equivalent. The overlay confines that
access to two containers on a network of their own:

- `docker-socket-proxy` is the only container with `/var/run/docker.sock`
  mounted (read-only). It has no authentication, and the Engine calls an
  update needs are host-root-equivalent on their own, so its flag list is not
  what protects you. Reachability is: the proxy sits on `idaria-control`
  alone, an `internal` network without a host-side address.
- `updater` is the only service on both `idaria-control` (to reach the proxy)
  and the application network `idaria` (so the middleware can call it, and it
  can check the middleware's `/health`). It has no published port and demands
  the shared `UPDATER_TOKEN` on every call.

Nothing on `idaria` (middleware, web-ui, postgres, any overlay sidecar) can
resolve or reach the proxy. **Never attach another service to
`idaria-control`**: whatever joins it can drive the Docker Engine, which means
it owns the host. Treat the updater the same way. It is root-equivalent by
design, and the middleware holds its token, so anything that takes over the
middleware can start an update to any release tag, older ones included.
Details: [`security-architecture.md`](security-architecture.md) §10f and
[`kernel/sidecars/updater/README.md`](../kernel/sidecars/updater/README.md).

```bash
# The updater rewrites IDARIA_VERSION in the project-root .env, so the file has
# to exist as a FILE before the bind mount is created.
touch .env
echo "UPDATER_TOKEN=$(openssl rand -hex 24)" >> .env
# On Linux, if your uid is not 1000, also set UPDATER_UID / UPDATER_GID.

# Add every overlay you already use (storage, embeddings, ...) to this command:
# without its file, compose recreates the middleware without that overlay's settings.
docker compose -f docker-compose.yaml -f docker-compose.update.yaml up -d
```

Then open **Admin → Update**, retype the target version to confirm, and start
the update. The page polls through the restart — the middleware is briefly
unavailable while its container is replaced.

#### Already running the overlay

Pull the new compose files, then re-run the overlay with **both** files, plus
every other overlay you normally use:

```bash
docker compose -f docker-compose.yaml -f docker-compose.update.yaml up -d
```

Compose creates `idaria-control` and recreates `docker-socket-proxy` and
`updater`. Your data is not touched, and neither are the middleware and web-ui
if compose started them on the release they run now. If Admin → Update
installed that release, compose restarts them once, on the same images,
because they still carry compose's configuration label from the previous
release. An update that is running at that moment is aborted, because the
updater keeps its job state in memory. A plain `docker compose up -d` without
the overlay leaves the old proxy and updater running on `idaria` as orphans
(compose only prints a warning), so the old exposure stays. Add
`--remove-orphans` only when your `-f` list contains every overlay you run;
otherwise it also removes the containers of the overlays you left out. Then
run the check below.

#### Checking the control network

Run this in the project directory after enabling the overlay, and again after
any change to Docker or the host firewall. If you start the stack with more
`-f` files or a `-p` project name, add them to the `compose()` line. The check
ends with one verdict and a matching exit code: `PASS` (0), `FAIL` (1) or
`INCONCLUSIVE` (2).

```sh
sh -eu <<'CHECK'
# Use the same -f files (and -p, if you use one) as for `up`.
compose() { docker compose -f docker-compose.yaml -f docker-compose.update.yaml "$@"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
unsure() { echo "INCONCLUSIVE: $*" >&2; exit 2; }
one() { case $2 in '' | *[!0-9a-f]*) unsure "expected one running $1 container" ;; esac; }

# 1. One running container per service, in this compose project.
PROXY=$(compose ps -q docker-socket-proxy) || unsure "docker compose failed; run this in the project directory"
UPDATER=$(compose ps -q updater) || unsure "docker compose failed"
MIDDLEWARE=$(compose ps -q middleware) || unsure "docker compose failed"
one docker-socket-proxy "$PROXY"; one updater "$UPDATER"; one middleware "$MIDDLEWARE"

# 2. The proxy is on the control network alone; that network is internal and
#    has two members (the updater has to prove below that it is the other one).
PROJECT=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$PROXY") ||
  unsure "cannot inspect docker-socket-proxy"
NET=$(docker network ls --format '{{.Name}}' --filter label=com.docker.compose.network=idaria-control \
  --filter "label=com.docker.compose.project=$PROJECT") || unsure "cannot list networks"
[ -n "$NET" ] || fail "project $PROJECT has no idaria-control network"
PROXY_NETS=$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{println $k}}{{end}}' "$PROXY") ||
  unsure "cannot inspect docker-socket-proxy"
[ "$PROXY_NETS" = "$NET" ] || fail "docker-socket-proxy is not on $NET alone: $PROXY_NETS"
NET_INFO=$(docker network inspect -f '{{.Internal}} {{len .Containers}}' "$NET") || unsure "cannot inspect $NET"
[ "$NET_INFO" = "true 2" ] || fail "$NET must be internal with two members (internal, members: $NET_INFO)"

# 3. The proxy's address on that network: exactly one dotted quad.
PROXY_IP=$(docker inspect -f "{{(index .NetworkSettings.Networks \"$NET\").IPAddress}}" "$PROXY") ||
  unsure "cannot read the proxy's address on $NET"
case $PROXY_IP in
  *[!0-9.]* | *.*.*.*.* | .* | *. | *..*) unsure "unexpected proxy address '$PROXY_IP'" ;;
  *.*.*.*) ;;
  *) unsure "unexpected proxy address '$PROXY_IP'" ;;
esac

# 4. Probe by name and by address. The probe exits 3 when the proxy answered
#    where it must not, 4 when an outcome proves nothing either way.
PROBE='
const expectReach = process.env.EXPECT === "reach";
const blockedBy = {
  name: ["ENOTFOUND"],
  address: ["TimeoutError", "EHOSTUNREACH", "ENETUNREACH", "ECONNREFUSED"],
};
const targets = [["name", "docker-socket-proxy"], ["address", process.env.PROXY_IP]];
Promise.all(targets.map(([kind, host]) =>
  fetch(`http://${host}:2375/_ping`, { signal: AbortSignal.timeout(4000) }).then(
    (res) => ({ kind, host, seen: res.status }),
    (err) => ({ kind, host, seen: String(err.cause?.code ?? err.name) }),
  ),
)).then((results) => {
  let code = 0;
  for (const { kind, host, seen } of results) {
    const verdict = expectReach
      ? (seen === 200 ? "reached" : "INCONCLUSIVE")
      : typeof seen === "number" ? "REACHABLE"
      : blockedBy[kind].includes(seen) ? "blocked" : "INCONCLUSIVE";
    console.log(`  by ${kind} (${host}): ${verdict} [${seen}]`);
    if (verdict === "REACHABLE") code = 3;
    else if (verdict === "INCONCLUSIVE" && code === 0) code = 4;
  }
  process.exitCode = code;
});'
probe() {  # probe <service> <container> <reach|blocked>
  echo "$1 -> docker-socket-proxy (expected: $3)"
  rc=0
  docker exec -e EXPECT="$3" -e PROXY_IP="$PROXY_IP" "$2" node -e "$PROBE" || rc=$?
  case $rc in
    0) ;;
    3) fail "$1 reaches the proxy: this host does not isolate $NET" ;;
    *) unsure "no clear answer from $1 (exit $rc); this is not a pass" ;;
  esac
}
# The updater has to get through first; otherwise "blocked" below proves nothing.
probe updater "$UPDATER" reach
probe middleware "$MIDDLEWARE" blocked
WEB_UI=$(compose ps -q web-ui) || WEB_UI=
if [ -n "$WEB_UI" ]; then one web-ui "$WEB_UI"; probe web-ui "$WEB_UI" blocked; fi
echo "PASS: only the updater reaches docker-socket-proxy ($PROXY_IP on $NET)"
CHECK
```

On an isolated host the output looks like this (addresses differ):

```text
updater -> docker-socket-proxy (expected: reach)
  by name (docker-socket-proxy): reached [200]
  by address (172.19.0.2): reached [200]
middleware -> docker-socket-proxy (expected: blocked)
  by name (docker-socket-proxy): blocked [ENOTFOUND]
  by address (172.19.0.2): blocked [TimeoutError]
web-ui -> docker-socket-proxy (expected: blocked)
  by name (docker-socket-proxy): blocked [ENOTFOUND]
  by address (172.19.0.2): blocked [TimeoutError]
PASS: only the updater reaches docker-socket-proxy (172.19.0.2 on <project>_idaria-control)
```

Depending on the runtime, the address probe ends in `TimeoutError`,
`EHOSTUNREACH`, `ENETUNREACH` or `ECONNREFUSED`. Those four, and `ENOTFOUND`
for the name, are the only answers the check counts as blocked, and only after
the updater has reached the proxy at the same name and address.

- **FAIL**: the proxy answered the middleware or the web-ui, or the layout is
  wrong (the proxy is on a second network, the control network is missing or
  not `internal`, or it does not have exactly two members). Treat the host as
  not isolating the control network. Stop the two services
  (`docker compose -f docker-compose.yaml -f docker-compose.update.yaml stop docker-socket-proxy updater`)
  and find out why before you start them again; the runtimes checked so far
  are listed in [`security-architecture.md`](security-architecture.md) §10f.
- **INCONCLUSIVE** is not a pass: the check could not tell. Typical causes are
  running it outside the project directory or without your `-p`, a service
  that is not running, an updater that cannot reach the proxy, or a probe
  error that says nothing about isolation, such as a failing DNS server. Fix
  the cause and run the check again.

### What the update does

1. Pulls every new image **before** stopping anything.
2. Pins `IDARIA_VERSION=<target>` in the project-root `.env`, so your next
   manual `docker compose -f docker-compose.yaml -f docker-compose.update.yaml up -d`
   (with the rest of your `-f` files, or a bare `up -d` with `COMPOSE_FILE`
   set, see [General upgrade steps](#general-upgrade-steps)) keeps the version
   you chose.
3. Recreates `middleware` and `web-ui` from their own container config — same
   labels, mounts, ports, restart policy, network aliases; only the image
   changes.
4. Waits for `/health` to report the **new** version.
5. On failure, restores the previous `.env` pin and the previous images.

### Limits worth knowing before you click

- **Compose only.** Fly.io and Kubernetes deployments update through their own
  pipelines — see [Updating a Fly.io deployment](#updating-a-flyio-deployment)
  below.
- **Postgres is never touched.** `pgvector/pgvector:pg17` owns your data
  volume and is on a hard-coded protected list.
- **Rollback restores images, not the database.** Kernel migrations under
  `kernel/migrations/` are forward-only and are applied automatically at
  boot, so a rolled-back image can meet an already-migrated schema. Snapshot
  the `postgres-data` volume before a major bump — step 2 of the general
  upgrade steps above is not optional just because the button exists.
- **Release tags only.** `latest`, `edge` and `sha-…` are refused: a moving tag
  makes both the rollback target and the health gate undecidable.
- **Single-instance stacks only.** A scaled service is refused rather than
  half-updated. "Rolling" here means recreate-with-seconds-of-downtime.

## Updating a Fly.io deployment

Fly runs each app as a Firecracker microVM, so the *Docker* executor cannot run
there. Since #696 there is a **Fly executor** that drives the Machines API
instead, deployed as its own tiny app:

```bash
IDARIA_WITH_UPDATER=1 ./fly/deploy.sh
```

That provisions `idaria-updater-<suffix>`, mints an **app-scoped deploy token**
per managed app (`fly tokens create deploy` — limited to one app, expirable,
revocable), and points the middleware at it. The updater app has no public
address at all: it is reachable only over the org's private 6PN network, and
additionally behind the shared `UPDATER_TOKEN`.

To add it to a stack that is already deployed, create the app and set the same
secrets by hand — the block in `fly/deploy.sh` is the reference list.

What it does per update: verify the tag exists in the registry **before**
touching anything, then, per app, take a lease, read the machine, change only
`config.image`, write it back with `current_version`, and wait for `started` —
finally gating on the middleware's `/health` reporting the new version, and
rolling both apps back if it does not.

> **It cannot make the version stick.** The compose updater writes
> `IDARIA_VERSION` into the project `.env`; on Fly there is no equivalent,
> because `fly deploy` reads the operator's *local* `fly.toml` and nothing
> server-side overrides it. Admin → Update says so next to the button. After a
> one-click update, change the `image` line in `fly/middleware.fly.toml` and
> `fly/web-ui.fly.toml` yourself, or the next plain `fly deploy` reverts the
> apps.

Without the updater app, a Fly deployment stays in notify-only mode — which is
also what the rest of this section describes:

| Admin → Update on Fly | |
|---|---|
| Running version | ✅ — the published image carries its `IDARIA_VERSION` stamp |
| "A newer release exists" | ✅ — checked against GitHub Releases |
| Audit trail | ✅ — the middleware has Postgres |
| Apply the update | ❌ without the updater app — notify-only; the page shows the `fly deploy` command. ✅ with it |
| Keep the chosen version across a later `fly deploy` | ❌ always — see the note above |

The update itself is a redeploy pinned to the release tag. Take the app names
from `fly apps list` (the deploy script names them `idaria-middleware-<suffix>`
and `idaria-web-ui-<suffix>`):

```bash
VERSION=v0.75.0

# Middleware first — it owns the schema migrations that run at boot.
fly deploy --app idaria-middleware-<suffix> --config fly/middleware.fly.toml \
  --image ghcr.io/byte5ai/idaria-middleware:$VERSION

# Wait for it to report the new version before moving the UI.
curl -s https://idaria-middleware-<suffix>.fly.dev/health | jq .version

fly deploy --app idaria-web-ui-<suffix> --config fly/web-ui.fly.toml \
  --image ghcr.io/byte5ai/idaria-web-ui:$VERSION
```

Admin → Update fills these commands in with your **actual** app names when the
middleware detects it is running on Fly (it reads `FLY_APP_NAME`), so they are
copy-pasteable rather than templates.

> **`--image` lasts one deploy.** It overrides the `[build] image` line for that
> invocation only. Whoever next runs a plain `fly deploy` — a config change, a
> secret rotation, anyone following the README — puts the app back on whatever
> the TOML says. **Update the `image` line in `fly/middleware.fly.toml` and
> `fly/web-ui.fly.toml` too**, or keep pinning `--image` on every future deploy.
>
> This is the Fly counterpart to the compose stack's `.env` pin, with one
> difference worth knowing: on compose the updater writes that pin for you, and
> on Fly nothing can — `fly deploy` reads the operator's local TOML and no
> server-side setting overrides it.

Fly keeps the previous release: `fly releases --app <app>` then
`fly deploy --image <previous ref>` (or `fly releases rollback`) puts it back.
Neither path rolls back on its own, so watch the deploy — and the same
forward-only-migration caveat applies, so snapshot the Postgres volume first
(`fly volumes snapshots create <volume-id>`).

Do **not** redeploy the `idaria-postgres-<suffix>` app as part of a version
bump: it holds the data volume, exactly as with the compose stack.

## Next release — an empty numeric setting means its default, not 0 (#2970)

A numeric setting of the kernel's config schema left empty (`FOO=` in `kernel/.env`, or a Compose
`environment:` entry that interpolates an unset shell variable) used to be read as 0. It now counts as unset and takes
its default, as an empty optional text setting always did. Settings with a lower bound above 0
stopped the boot on a blank (`Too small: expected number to be >=4`); they now start with the
default. No file shipped in this repository sets a numeric setting to a blank.

**Check your environment for blank numeric settings.** For the settings below 0 is allowed and
has a meaning of its own, so a blank silently selected that meaning. After the update the same
blank selects the default. The first ten loosen something that the blank had closed (a
credential that stays valid longer, stored chat content kept longer, spend and messages that
are now allowed, more model calls); the last two tighten.

| Setting | A blank used to mean | A blank now means | Keep the old behaviour with |
|---|---|---|---|
| `CONDUCTOR_WEBHOOK_SECRET_GRACE_SECONDS` | rotating a webhook secret cut over at once | the superseded secret stays valid for 3,600 s | `=0`, or `?immediate=true` on the rotation |
| `CHAT_MESSAGES_GRACE_MS` | events of an ended subscription went at the next cleanup run | they are kept up to six more hours (21,600,000 ms); an event older than `CHAT_MESSAGES_MAX_AGE_DAYS` still goes at the next run | `=0` |
| `TRIGGER_MONTHLY_USD_PER_AGENT` | no firing with a budget above 0 could reserve spend | up to 25 USD per agent and month | `=0` |
| `TRIGGER_MONTHLY_USD_PER_INSTANCE` | no firing with a budget above 0 could reserve spend | up to 200 USD per instance and month | `=0` |
| `TRIGGER_MAX_USD_PER_FIRING` | a trigger asking for a budget above 0 per firing was refused (`budget_too_high`) | up to 1 USD per firing | `=0` |
| `TRIGGER_MAX_USD_PER_TRIGGER` | a trigger asking for a total budget above 0 was refused (`budget_too_high`) | up to 20 USD per trigger | `=0` |
| `PROACTIVE_MAX_PER_HOUR` | a recipient without a limit of their own got no proactive message | six per hour | `=0` |
| `LLM_MODEL_DISCOVERY_INTERVAL_MS` | provider model lists were read at boot only | they are re-read every six hours | `=0` |
| `FACT_CHECK_MAX_RETRIES` | no correction retry (value written when the fact check is first installed) | one retry | `=0` |
| `FACT_CHECK_AMOUNT_TOLERANCE` | amounts had to match exactly (value written when the fact check is first installed) | a tolerance of 0.01 | `=0` |
| `AGENT_TURN_MAX_PER_MINUTE` | no ceiling on kernel-run turns per agent | 60 per minute | `=0` |
| `AGENT_TOMBSTONE_RETENTION_DAYS` | a deleted agent could be purged without confirmation at once | only after 30 days | `=0` |

What to do: write `=0` wherever the blank was meant as 0, before you update. Three effects are
not undone by correcting the setting afterwards:

- A webhook secret rotated with the default grace keeps its superseded secret valid until the
  stored deadline. Rotating again with `?immediate=true` ends it; that rotation issues a new
  secret, so configure the sender with the secret it returns, or its calls get
  `401 webhook.bad_signature`.
- Spend a trigger has already caused stays spent.
- `FACT_CHECK_MAX_RETRIES` and `FACT_CHECK_AMOUNT_TOLERANCE` are stored when the fact check is
  first installed and not read again. If that first install happens after the update with the
  setting blank, the default is what is stored; change `fact_check_max_retries` or
  `fact_check_amount_tolerance` in the fact check's plugin settings.

Not affected: `WS_SESSION_FRAME_RECHECK_MS` already treated a blank as unset, and
`TOPIC_UPPER_THRESHOLD`, `TOPIC_LOWER_THRESHOLD` and `GRAPH_EMBEDDING_MAX_CONCURRENT` reach
their plugin through the environment seeds, which never took a blank as a value (PLG-34).
A blank on any other numeric setting of the config schema stopped the boot before, so nothing
ran with it. A setting the kernel reads outside the schema is unchanged: a blank
`MCP_RESCAN_INTERVAL_MS` is still 0 and turns the periodic MCP re-scan off.

## Next release — a new sign-in account needs an address with a real domain

- A new account is refused when the domain of its address has no dot or is not
  a domain name: `user@intranet`, `admin@localhost`, `user@10.0.0.1`,
  `user@[10.0.0.1]`. Creating a user (Access → Users, or
  `POST /api/v1/admin/users`) answers `400 admin_users.invalid_email`, the
  setup wizard `400 auth.setup_invalid_email`.
- **`ADMIN_BOOTSTRAP_EMAIL` with such an address no longer seeds the first
  administrator.** On an empty database the boot logs
  `ADMIN_BOOTSTRAP_EMAIL "…" is not a valid email` and leaves the setup wizard
  open. Set an address like `admin@example.com` before the first boot of a new
  instance. An instance that already has users is not affected: the seed only
  runs on an empty `users` table.
- Existing accounts are untouched: an account with a dotless address keeps
  signing in and keeps everything it owns. No schema change, no migration and
  no new environment variable.

## Next release — the Claude CLI profile is always isolated (#2835)

- Every Claude CLI spawn now runs in the isolated profile, also on a macOS
  keychain login, where `auto` used to keep the inherited home. On such a
  machine, sign in to the subscription once more in Settings.
- **`IDARIA_CLI_PROFILE=inherit` is gone and refuses the boot** with
  `inherit was removed (#2835)`. Remove the setting; `auto` and `isolated`
  still parse and mean the same. Server images set `CLAUDE_CONFIG_DIR` and
  are unaffected.
- No schema change and no new environment variable.

## Next release — the published image no longer bundles the Claude CLI (#2944)

The `idaria-middleware` image is now built with `INSTALL_SUBSCRIPTION_CLIS=false`
([MOD-12](areas/models.md#mod-12)): redistributing the proprietary CLI in a public
image is a licence risk.

- **Agents on the Claude subscription (`claude-cli`) stop answering after the
  update** until the CLI is installed again. Open **System → LLM access** in the admin UI and install it (it goes into `CLI_TOOLS_DIR` on the volume and survives
  later updates), or build a derived image; both ways are in
  [Deployment](deployment.md#subscription-clis-claude-promax-and-others). An
  install made earlier through the admin UI is already on the volume and keeps
  working.
- **The sign-in stays.** It lives in `/data/claude-cli`, not in the image, so you
  do not sign in again.
- API-key agents are not affected. No schema change and no new environment variable.

## Next release — the desktop app is gone (ADR 0481)

idaria ships as a server only
([ADR 0481](adr/0481-idaria-ships-as-a-server-only.md)). Compose, Fly.io,
Render and your own host are unchanged; nothing to do there.

- **Installed desktop apps get no further updates.** Releases carry no
  installers and no update feed any more, so an installed app finds nothing to
  install and stays on the version it runs. Its data stays in the app's own
  data directory; this release brings no tool that moves it into a server
  install. To keep using idaria, set up a server install
  ([Getting started](getting-started.md), [Deployment](deployment.md)).
- **`IDARIA_DESKTOP_EMBEDDED` is gone.** A leftover entry in an env file is
  ignored. The first-admin wizard always asks for the setup token (an
  `ADMIN_BOOTSTRAP_*` env seed still creates the first admin without one), an
  MCP OAuth flow started from a session never completes in a browser without a
  signed-in session, and
  the update platform reports `fly` or `unknown`.
- **GitHub's "Latest" flag** now goes to the highest published release, best
  effort: if the release workflow cannot set it, it stays on an older release
  until the next release or the repair command in
  [DEP-6](areas/deployment.md#dep-6). It was reserved for releases with
  desktop installers before. Server update checks read the release list, not
  the flag.
- No schema change and no new environment variable.


> **The sections from here to "persona skills are working modes" ship in one release.** Each
> describes one rename and spells the other names as they were when it was written. Where two
> sections disagree, the later name is the current one: the route prefix is `/api/v1/admin/`
> (only `/api/v1/operator/mcp-oauth/callback` stays), the manifest block is `blueprint`
> (`blueprint.omits`), the service is `adminJobs@1`, the types are `PrivacyShieldService` and
> `AgentRuntimeWorkingMode`, and the refusal code is `blueprint_omission`.

## Next release — the kernel's source lives in `kernel/` (ADR 0479)

**Breaking for source builds and for contributors. An instance that runs the released images
changes nothing:** the image does not contain the folder name, there is no migration, and every
name a running stack holds stays (list below).

The top-level folder `middleware/` of the repository is `kernel/`. Old paths are not aliased; no
symlink is left behind.

### If you build or run from source

- **Move your local environment file by hand:** `git mv` does not move an untracked file.

  ```bash
  mv middleware/.env kernel/.env      # after pulling; the old folder then only holds leftovers
  ```

  Compose reads `kernel/compose.defaults.env` and, if it exists, `kernel/.env`. A file left at
  `middleware/.env` is **not read and nothing warns about it**: the kernel then starts without
  your model key, `VAULT_KEY` and every other setting from that file. Check this first when the
  stack comes up "empty" after the update.
- **Other untracked leftovers** stay in the old folder too: `middleware/node_modules`,
  `middleware/dist`, `middleware/data`, `middleware/.uploaded-packages`, local SQLite files.
  Move the data you need (`data/`, `.uploaded-packages/`) to `kernel/`, reinstall and rebuild
  there (`cd kernel && npm install && npm run build`), then delete `middleware/`.
- **Commands:** every `cd middleware` is `cd kernel`; `npm --prefix middleware` is
  `npm --prefix kernel`.
- **Your own scripts, CI and Compose overrides** that name `middleware/…` (build contexts such as
  `middleware/sidecars/pii-detector`, `env_file` entries, `COPY` lines of a derived Dockerfile):
  replace the path prefix with `kernel/`.
- **The instance migration tool** (`scripts/rebrand/migrate-instance.mjs`) takes `--kernel-dir`
  and `REBRAND_KERNEL_DIR`; `--middleware-dir` and `REBRAND_MIDDLEWARE_DIR` are gone.
- **Log filters:** kernel log lines start with `[kernel]`, no longer with `[middleware]`.
  Saved searches and alerts on the old prefix stop matching. The Compose service is still
  `middleware`, so `docker compose logs middleware` is unchanged.
- **The Builder's platform line** in the model prompt and the workspace's npm name are
  `idaria-kernel` (was `idaria-middleware`); the *image* keeps its name.

### If you contribute

- Worktrees and open branches: merge `main` first. Git follows the renames for files you edited;
  a file you **added** under `middleware/` is not moved for you and recreates the folder. Move it
  to `kernel/`; `kernel/test/kernelFolderVocabularyGuard.test.ts` fails otherwise.
- Per worktree, `node_modules` and `dist` are rebuilt under `kernel/` (first build at full cost).
- Internal names: `MIDDLEWARE_ROOT` → `KERNEL_ROOT`, `middlewareRoot` → `kernelRoot`,
  `MIDDLEWARE_DIR` → `KERNEL_DIR`; `.github/actions/middleware-setup` →
  `.github/actions/kernel-setup`; `docs/middleware-agent-handoff.md` →
  `docs/kernel-agent-handoff.md`.
- "middleware" stays where it means a function in a request handler chain (Express).

### Names that stay (do not rename them in your deployment)

| Name | Why it stays |
|---|---|
| Compose service `middleware`, its DNS name `http://middleware:8080` | the updater finds and recreates the container by it; a renamed service leaves an orphan holding port 8080 |
| Volume `middleware-data` | a renamed volume is a new, empty one: no vault key, no uploaded packages |
| Image `ghcr.io/byte5ai/idaria-middleware` | the updater pulls the running container's image under its name |
| `MIDDLEWARE_URL` (idaria Admin) | an in-place update keeps the container's environment |
| `UPDATER_SERVICES=middleware,web-ui`, `UPDATER_FLY_APP_MIDDLEWARE`, `UPDATER_FLY_TOKEN_MIDDLEWARE` | derived from the service name |
| Render service `idaria-middleware`, Fly apps `idaria-middleware-<suffix>`, `fly/middleware.fly.toml` | named after the image; a Fly app cannot be renamed |
| Desktop bundle folder `Resources/idaria/middleware` | installed apps hold it |
| Required checks `middleware (lint + typecheck + test)`, `audit (high+critical block) (middleware)` | branch protection and open pull requests name them |

### Other repositories that name the path

They follow in their own pull requests; until then their builds that read from a clone of this
repository fail on a checkout of this release.

- **idaria Admin:** `scripts/build-tokens.mjs` and about 70 comments cite `middleware/…` files;
  no behaviour depends on the path. Its `MIDDLEWARE_URL` and the `fly/middleware.fly.toml`
  command it prints stay correct.
- **Plugin and app repositories with CI that checks out a part of this repository:**
  `idaria-agent-facilitator` (`.github/workflows/ci.yml` sparse-checks out
  `middleware/src/plugins/zipExtractor.ts`; `docs/acceptance-matrix.md` cites kernel tests as
  `idaria:middleware/test/…`), `idaria-integration-pleo` (sparse checkout of
  `middleware/packages/conductor-core`), `idaria-ui` (`ci.yml`, `release.yml` and
  `scripts/sync-canvas-schema.mjs` read `middleware/packages/canvas-core`).
- **Every repository that calls `scripts/plugin-sdk-setup.mjs`** against a clone: the script now
  builds `<clone>/kernel`, so the clone has to be of this release or later.
- **Deep links** such as `github.com/byte5ai/idaria/tree/main/middleware/…` in READMEs and
  manifests break without an error.

## Next release — `archetype` is `blueprint`, `facilitator` is `moderator` (ADR 0456, ADR 0457)

**Breaking** for every instance that has the moderation engine installed
(`@idaria/agent-facilitator`), for authors of plugins of the kind `archetype`, for agent
templates that name an archetype, for the operator UI and for scripts that call the operator
API. The code now uses the product words: an agent is built from a **blueprint**, the agent
that leads a group through a process is a **moderator**, the process is a **moderation**. Old
names are not aliased: what still carries one is refused by name.

- **Database.** Migrations `0155_agent_blueprints` and `0156_moderator_moderation` run at
  boot. They rename the table `agent_archetypes` to `agent_blueprints`, the columns
  `agents.archetype` and `agents.archetype_settings` to `agents.blueprint` and
  `agents.blueprint_settings`, and the blueprint id `facilitator` to `moderator` on every
  agent, deleted ones included. Stored values follow (`holder_kind`
  `archetype_process` → `blueprint_process`, notice code `archetype_plugin_removed` →
  `blueprint_plugin_removed`, trigger context `facilitation` → `moderation`), and the
  neutrality contract in the stored prompt of each moderator is rewritten in the new words.
  Rows of the admin audit log keep the action they were written with
  (`agent.archetype_settings_change`, `conductor.facilitation_terminate`). SQL of your own
  that reads the old table or columns has to follow.
- **No rollback.** The release before does not read the renamed table and columns. Going back
  means restoring the Postgres backup taken before the update.
- **There is a gap, and it is accepted.** The old kernel only knows the manifest kind
  `archetype`, the new one only `blueprint`; no version of the moderation engine runs on
  both. After the kernel update an installed engine that still declares `kind: archetype`
  does not start. The store lists it as installed and not started, with the code
  `kind_retired` and a message that names `blueprint`. Until its current version is installed,
  moderators answer that they are out of service, and running moderations wait.
- **Order.** Kernel and operator UI together (the pinned UI of the release), then right
  after it the current version of the moderation engine from the store, or by upload. The
  plugin keeps its id `@idaria/agent-facilitator`, and with it its database schema, its roles,
  its configuration, secrets and grants. An older UI sends and reads the old field names and
  cannot create or show moderators.
- **Upload and install** of a package of kind `archetype` answer `422 package.retired_kind`
  and `422 install.retired_kind`. A package of kind `blueprint` that still writes the block
  `archetype:` or the id `facilitator` is refused with `package.retired_manifest_name`.
- **Plugin authors (kind `archetype`):** declare `kind: blueprint` and rename the block
  `archetype:` to `blueprint:`. A plugin that delivered the id `facilitator` delivers
  `moderator`. From `@idaria/plugin-api`:

  | Before | Now |
  |---|---|
  | `AgentProfile.archetype`, `.archetypeSettings` | `AgentProfile.blueprint`, `.blueprintSettings` |
  | `AgentProfile.kind === 'facilitator'`, directory entry `archetype` | `kind === 'moderator'`, `blueprint` |
  | `archetypeProcessesServiceName`, service `archetypeProcesses:<id>`, `ArchetypeProcess*` | `blueprintProcessesServiceName`, `blueprintProcesses:<id>`, `BlueprintProcess*` |
  | end-of-service reason and notice code `archetype_plugin_removed` | `blueprint_plugin_removed` |
  | `FACILITATION_ENGINE_CAPABILITY` (`facilitationEngine@1`) | `MODERATION_ENGINE_CAPABILITY` (`moderationEngine@1`) |
  | `FACILITATION_FOLLOWUP_SERVICE_NAME` (`facilitation.followup`), `FacilitationFollowupService`, `FollowupGrant.facilitationId` | `MODERATION_FOLLOWUP_SERVICE_NAME` (`moderation.followup`), `ModerationFollowupService`, `FollowupGrant.moderationId` |
  | service `facilitatorConversations@1`, refusal `not_facilitator` | `moderatorChats@1`, `not_moderator` |
  | trigger context kind `facilitation` | `moderation` |
  | decoration id `facilitation_poll` (channel plugins render it) | `moderation_poll` |

  The version of `@idaria/plugin-api` stays 2.0.0; these names are part of that major.
- **Agent templates:** write `blueprint:` where a template wrote `archetype:`, and
  `blueprint: moderator` where it wrote `facilitator`. An export of the old form is refused
  on upload with the field named; edit the two words and upload it again.
- **Operator API.** Paths, fields and codes that changed:

  | Where | Before | Now |
  |---|---|---|
  | list of what an agent can be built from | `GET /api/v1/operator/archetypes` | `GET /api/v1/admin/blueprints` |
  | per-agent settings | `…/agents/:slug/archetype-settings` | `…/agents/:slug/blueprint-settings` |
  | state of the engine | `GET …/agents/facilitation-engine` | `GET …/agents/moderation-engine` |
  | agent bodies and answers | `archetype`, `archetype_settings` | `blueprint`, `blueprint_settings` |
  | value of that field | `facilitator` | `moderator` |
  | `409` on a part the blueprint leaves out | `facilitator_omission`, `archetype_omits` | `blueprint_omission`, `blueprint_omits` |
  | `422` of the neutrality contract | `facilitator_contract_violation` | `moderator_contract_violation` |
  | install and upload confirmation | `confirm_archetype`, `install.archetype_confirmation_required`, `package.archetype_confirmation_required`, reason `becomes_archetype` | `confirm_blueprint`, `install.blueprint_confirmation_required`, `package.blueprint_confirmation_required`, `becomes_blueprint` |
  | other codes | `archetype_plugin_not_running`, `archetype_settings_unavailable`, `invalid_archetype_settings`, `foreign_archetype`, `archetype_not_default`, `archetype_name_shared` | the same with `blueprint` |
  | plugin kind in store and catalog answers | `archetype` | `blueprint` |
  | audit action of a settings change | `agent.archetype_settings_change` | `agent.blueprint_settings_change` |

  `POST /api/v1/admin/agents` with the field `archetype`, or with
  `blueprint: "facilitator"`, answers `400` and names the new word.
- **Reserved slug.** No agent can be created with the slug `moderation-engine` (before:
  `facilitation-engine`); the path above would shadow it. The migrations
  do not check for an existing agent of that slug; its detail path would answer with the
  engine state instead of the agent.
- **Working modes.** The check that a working mode of a moderator does not replace its
  identity still accepts "facilitator" in text you wrote; nothing to edit there.
- **Logs.** Kernel lines that said `archetype plugin`, `facilitation engine` and
  `facilitator` say `blueprint plugin`, `moderation engine` and `moderator`. Adjust log
  filters that match them.
- **No environment variable and no config key** carries one of the old names; nothing to
  change there.

## Next release — "privacy guard" is the Privacy Shield, the "verifier" is the fact check

**Breaking.** The code follows the glossary for the two safety functions, as a hard cut: the
former names are gone from plugin ids, packages, environment variables, setup keys, HTTP
fields, the chat stream, error codes, tables and stored values. Nothing is aliased. Where an
ignored old name would switch protection off, the kernel refuses to start or the plugin
refuses to activate, and the message names what to set instead.

**The public API `/api/public/v1` changes with it.** Clients that read the chat stream or the
non-streaming chat result must follow in the same release:

| Before | Now |
|---|---|
| stream event `verifier` | stream event `fact-check` |
| field `verifier` on `done` and on the chat result | field `factCheck` |
| `answerSource: "verifier-blocked"` | `answerSource: "fact-check-blocked"` |

A client that still compares against `verifier-blocked` treats a withheld answer as an
ordinary one and shows the notice text as the answer. The receipt field `verifierEgress`
keeps its name (see "Kept names" below).

### What an administrator must change

1. **Environment.** Rename before the update, in every place the deployment sets them
   (`.env`, compose overlays, secrets store). The kernel refuses to boot while an old name is
   set, also when it is set to the empty string:

   | Before | Now |
   |---|---|
   | `IDARIA_PRIVACY_FORCE_GUARDED` | `IDARIA_PRIVACY_FORCE_SHIELDED` |
   | `VERIFIER_ENABLED` | `FACT_CHECK_ENABLED` |
   | `VERIFIER_MODE` | `FACT_CHECK_MODE` |
   | `VERIFIER_MODEL` | `FACT_CHECK_MODEL` |
   | `VERIFIER_MAX_CLAIMS` | `FACT_CHECK_MAX_CLAIMS` |
   | `VERIFIER_AMOUNT_TOLERANCE` | `FACT_CHECK_AMOUNT_TOLERANCE` |
   | `VERIFIER_MAX_RETRIES` | `FACT_CHECK_MAX_RETRIES` |
   | `VERIFIER_RESAMPLE_ON_BORDERLINE` | `FACT_CHECK_RESAMPLE_ON_BORDERLINE` |

2. **Back up first.** Postgres, `installed.json`, `builtin-uninstalls.json` and the vault
   file. The update rewrites all four, and an image rollback across it is not possible: an
   older kernel looks for its two safety plugins under the former ids and finds neither their
   settings nor their grants. To go back, restore the backup.
3. **Update the Operator UI in the same release** (`byte5ai/idaria-admin`, pin bump). The old
   UI reads `force_guarded`, sends the mode `guarded` and links to the former plugin id.
4. **Update channel plugins and other plugins in the same release** if they come from their
   own repositories (see "Plugin authors").
5. **Check after the update:** `GET /api/v1/admin/runtime/privacy-posture` reports
   `shield_active: true` and your `force_shielded`; the Privacy Shield plugin shows your
   deny-list and cleared fields; the fact check plugin shows `fact_check_mode` as before.

### What the update moves by itself

- **Plugin ids.** `@idaria/plugin-privacy-guard` is `@idaria/plugin-privacy-shield`,
  `@idaria/verifier` is `@idaria/fact-check`. Before any plugin starts, the kernel moves the
  entry in `installed.json` (with its configuration: deny-list `custom_terms`,
  `custom_patterns`, `non_personal_fields`, `mask_user_prompt`, the detector URL), an
  uninstall mark in `builtin-uninstalls.json`, and the vault scope. Core migration
  `0157_privacy_shield_fact_check.sql` moves the id in the agent bindings and in every grant
  table. A second start changes nothing.
- **Setup keys of the fact check.** `verifier_enabled`, `verifier_mode`, `verifier_model`,
  `verifier_max_claims`, `verifier_amount_tolerance`, `verifier_max_retries`,
  `verifier_resample_on_borderline` and `verifier_decision_model` become `fact_check_…`, in
  `installed.json` and in `agent_plugins.config`. An instance in `enforce` stays in `enforce`.
  A configuration that still carries an old key afterwards (an imported profile, a hand-edited
  file) leaves the plugin errored with `config_key_retired`; it is not read and not ignored.
- **Privacy mode value.** The per-plugin `_privacy_mode` value `guarded` is `shielded`
  (`bypass` and `per_tool` stay). Stored values are moved; a write of `guarded` is refused
  with the new value in the message.
- **Tables.** Knowledge-graph migration `0043_fact_check_tables.sql` renames
  `verifier_verdicts` and `verifier_contradictions` to `fact_check_verdicts` and
  `fact_check_contradictions` (rows kept) and moves `token_usage.source` from `verifier` to
  `fact-check`. Queries and dashboards of your own that read these tables need the new names.
- **Stored chat sessions.** Memory migration `0002_chat_session_fact_check_keys.sql` moves
  the message keys `verifier` and `verifierBlocked` to `factCheck` and `factCheckBlocked`, so
  earlier sessions keep their badge and a withheld answer stays marked. It runs on the
  Postgres memory store; sessions of a file-based development store are not rewritten.

### Other renamed names

- **HTTP:** `GET …/runtime/privacy-posture` answers `force_shielded` (was `force_guarded`);
  `409 install.privacy_guard_required` is `install.privacy_shield_required`;
  `privacy_guard_not_installed` is `privacy_shield_not_installed`; chat session documents
  (`PUT/GET /api/chat/sessions/:id`) carry `factCheck` and `factCheckBlocked`.
- **Capability and service:** `verifier@1` is `factCheck@1`, the service name `verifier` is
  `factCheck`, the turn hook `onVerifierBlocked` is `onFactCheckBlocked`, the model role
  `verifier` is `factCheck`, the decision task `verifier.evidence-judge` is
  `fact-check.evidence-judge`, the channel decoration `verifier_badge` is `fact_check_badge`.
- **Logs:** `[verifier/…]` is `[fact-check/…]`, `[harness-verifier]` is
  `[harness-fact-check]`, `[privacy-guard v4]` is `[privacy-shield v4]`. Adjust log filters
  and alerts.

### Plugin authors

- `@idaria/plugin-api` (2.0.0, unreleased): `PrivacyGuardService` → `PrivacyShieldService`;
  `PRIVACY_FORCE_GUARDED_ENV_VAR` → `PRIVACY_FORCE_SHIELDED_ENV_VAR`; `PRIVACY_MODE_VALUES`
  and `resolveEffectivePrivacyMode` say `'shielded'`; `VerifierEgressSummary` →
  `FactCheckEgressSummary`; `PrivacyEgressStage` is `'turn' | 'fact-check'`;
  `PrivacyVerifierProjectionRequest` → `PrivacyFactCheckProjectionRequest`;
  `projectVerifierText` → `projectFactCheckText`. A privacy provider that still implements
  the old method name has every evidence request of the fact check blocked (fail-closed).
- `@idaria/channel-sdk`: `VerifierResultSummary`, `VerifierSummaryReason`,
  `VerifierWithheldCause`, `VerifierBadge`, `VerifierBlockedCause` → `FactCheck…`;
  `ChatTurnResult.verifier`, `done.verifier` and `SemanticAnswer.verifier` → `factCheck`;
  stream event type `'fact-check'`; `AnswerSource` value `'fact-check-blocked'`;
  `verifierSummaryHasEvidence`, `composeVerifierBlockedText`, `verifierBlockedCause` →
  `factCheckSummaryHasEvidence`, `composeFactCheckBlockedText`, `factCheckBlockedCause`.
- `@idaria/llm-provider-api`: `ModelRole` member `'factCheck'`.
- A manifest that requires `verifier@^1` must require `factCheck@^1`. A decision-model
  provider must answer the task id `fact-check.evidence-judge`.

### Kept names

- **`verifierEgress` in privacy receipts.** Receipts are hash-chained and signed; stored rows
  are never rewritten. The key keeps its name in old and new receipts, so one reader shows
  both. Its type is `FactCheckEgressSummary`.
- **Audit rows** (`admin_audit`) keep the former plugin ids as written. **Signed profile
  snapshots and exported bundles** that list a former plugin id install nothing for that
  entry: export them again after the update.
- Other things called "verifier" are not the fact check and keep their names: the PKCE
  `code_verifier`, the Teams SSO token check, the provider credential check, the skill and
  plugin scanners (`verifier_version`) and the offline checker of the receipt chain.

## Next release — bot, clarifying question, sign-in mode, acknowledgement

**Breaking, no alias.** Four more words of the glossary reach the code. Update the Operator UI
together with the kernel; an older UI calls routes that no longer exist.

**Database.** Core migration `0158_bot_sign_in_mode_acknowledgement.sql` runs at boot. It renames
`agent_channel_identities` to `agent_bots`, `skill_verdict_acks` and `mcp_tool_verdict_acks` to
`…_acknowledgements`, the columns `acked_by|at` (and `plugin_verdicts.ack_by|at|severity`) to
`acknowledged_…`, and `mcp_servers.delegation` to `sign_in_mode`, with their constraints, indexes
and triggers. No row and no value changes: `per_user` and `service` stay. `admin_audit` rows keep
the action names they were written with (`agent.channel_identity.set`, `mcp_server.delegation_change`,
`mcp_server.verdict_ack`); new rows use the new ones, so a report over both periods filters on
both.

**No rollback by image.** A kernel older than this release finds no bot table (own bots other than
Teams stop routing, without an error), reads every MCP server as `per_user` (servers with the
shared sign-in stop working for routines and workflows) and fails on the verdict tables. Take a
database backup before the update; to go back, restore it.

**HTTP API** (old → new):

| Old | New |
|---|---|
| `GET\|PUT\|DELETE /api/v1/operator/agents/:slug/channel-identities[/:channelType]`, answer field `identity` | `…/bots[/:channelType]`, answer field `bot` |
| agent list field `own_identity_channels` | `own_bot_channels` |
| `agent_has_identity`, `identity_not_found`, `channel_identity_release_failed`, `agent_identities_unavailable` | `agent_has_bot`, `bot_not_found`, `bot_release_failed`, `agent_bots_unavailable` |
| `PUT /mcp-servers/:id/delegation`, body and answer `delegation`; `PUT /mcp-grants` body `delegation`, answer `delegation`, `delegationScope` | `PUT /mcp-servers/:id/sign-in-mode`, `signInMode`; `signInMode`, `signInModeScope` |
| `invalid_delegation`, `delegation_confirmation_required`, `delegation_identity_unresolved` | `invalid_sign_in_mode`, `sign_in_mode_confirmation_required`, `sign_in_mode_identity_unresolved` |
| MCP catalog field `recommendedDelegation` | `recommendedSignInMode` |
| `POST …/verdict/ack` (skills, MCP tools, store plugins), answer `{ ack }` | `POST …/verdict/acknowledgement`, answer `{ acknowledgement }` |
| verdict fields `ackedBy`, `ackedAt`, `ackBy`, `ackAt`, `ackSeverity`, `ack`; grant fields `acked`, `ackStale` | `acknowledgedBy`, `acknowledgedAt`, `acknowledgedSeverity`, `acknowledgement`; `acknowledged`, `acknowledgementStale` |
| `mcp_server_has_unacked_risks`, `mcp_tool_unacked_risk`, `store.ack_failed` | `mcp_server_has_unacknowledged_risks`, `mcp_tool_unacknowledged_risk`, `store.acknowledgement_failed` |
| Builder `POST /drafts/:id/user-choice/:choiceId`, events `user_choice_required\|resolved`, codes `builder.user_choice_*` | `…/clarifying-question/:choiceId`, `clarifying_question_required\|resolved`, `builder.clarifying_question_*` |
| chat answer and stream `done` field `pendingUserChoice` | `pendingClarifyingQuestion` |

A body that still sends `delegation` to one of the two MCP routes is answered `400` with
`{ error: 'retired_field', field: 'delegation', renamed_to: 'signInMode' }`. The other old routes
answer `404`.

**Plugin authors.**

- Blueprint manifest: `requires: [own_channel_identity]` is `requires: [own_bot]`, and
  `adds: [own_identity_send]` is `adds: [own_bot_send]`. A package with an old word is refused at
  upload and install, and an installed one is not activated at boot; the message names the word to
  write. Release the plugin before the kernel update.
- `@idaria/plugin-api` (still 2.0.0, not yet published): `asOwnIdentity` is `asOwnBot` on
  `ChatSendRequest` and `ChatSendCapabilities` (the chat send service), and
  `AgentProfile.ownIdentityChannelTypes` is `ownBotChannelTypes`.
- `@idaria/channel-sdk`: `PendingUserChoice` is `PendingClarifyingQuestion`, and the field
  `pendingUserChoice` of a turn result and of the stream's `done` event is
  `pendingClarifyingQuestion`. A channel plugin that reads the old field shows no card.
- A tool that asks through its result returns `_pendingClarifyingQuestion` in place of
  `_pendingUserChoice`. The old key raises no card; the kernel logs it with the key to write.
- Unchanged: the tool name `ask_user_choice`, the choice card (`OutgoingChoiceCard`), the
  provider contract `AgentIdentityProvider` / `registerAgentIdentityProvider`, the outcome
  `no_identity`, and everything about a person's channel identity.

**MCP catalog.** A catalog document says `recommended_sign_in_mode`. A document that still says
`recommended_delegation` is not read at all; the log line `[mcpCatalog] "<source>" not read`
names the key, and the curated entries of that source are missing from the picker until the
source is released with the new key. Servers that are already connected are not affected.

## Next release — plugin and MCP registries are sources; the fast path is the fast lane (glossary 2026-12-11)

**Breaking** for every deployment that sets `REGISTRY_URLS` or `REGISTRY_FETCH_TIMEOUT_MS`,
for the operator UI, for scripts that call the operator API, for blueprint plugins that omit
the fast lane, for decision-model providers and for clients that read the chat stream. The
code follows the glossary: what the store is fed from is a **plugin source**, where MCP
servers are looked up is an **MCP source**, and the lane that answers a simple data question
without the full model loop is the **fast lane**. Old names are not aliased.

**Back up the database before you update, and do not rely on the automatic rollback.** Core
migration `0159_plugin_and_mcp_sources.sql` renames the table `mcp_registries` to
`mcp_sources` and the column `mcp_servers.registry_id` to `mcp_source_id`. The self-updater
rolls back images, not migrations: the previous kernel cannot read the renamed schema. If
the update does not come up, restore the database backup together with the old image.

- **Environment variables (the kernel refuses to boot while an old one is set, even empty).**
  Rename them in your `.env`, compose file, Key Vault or Fly secrets *before* you update:

  | Old | New |
  |---|---|
  | `REGISTRY_URLS` | `PLUGIN_SOURCES` |
  | `REGISTRY_FETCH_TIMEOUT_MS` | `PLUGIN_SOURCE_FETCH_TIMEOUT_MS` |

  The refusal reads `Invalid configuration: - REGISTRY_URLS: renamed to PLUGIN_SOURCES …`.
  `kernel/.env.example` shipped both only as comments, so a copied `.env` is affected
  only where someone uncommented them.
- **What moves by itself.** Nothing here needs a manual step:
  - the stored list of plugin sources (`platform_settings`, key `registry.list` →
    `plugin_source.list`), by migration `0159` and again by the kernel before it seeds the
    default source, so a list you emptied stays empty and a private source stays configured;
  - the tokens of private plugin sources and of MCP sources stay where they are in the vault
    (owners `__registries__` and `@idaria/mcp-registry` keep their names);
  - `uploaded_by` of packages that were downloaded (`registry:<name>` → `source:<name>` in the
    upload index);
  - the setup of the fast lane: the keys `fast_path_*` in the stored configuration of
    `@idaria/fast-path` become `fast_lane_*` before any plugin starts. An instance that had
    emptied the tool list or set the channels to `none` keeps the fast lane off. The plugin
    keeps its id `@idaria/fast-path`, and with it its configuration, grants and learned plans.
- **Operator API (old paths answer 404, old fields are gone).**

  | Old | New |
  |---|---|
  | `GET/POST/PATCH/DELETE /api/v1/admin/registries[/:name]` | `/api/v1/admin/plugin-sources[/:name]`, list field `sources` |
  | `POST /api/v1/install/registry/:id` | `POST /api/v1/install/source/:id`, response field `source` |
  | `GET /api/v1/store/plugins` → `registries`, `plugin.registry` | `sources`, `plugin.source` (`{ name, download_url, sha256 }`) |
  | `…/mcp-registries[/:id]` | `…/mcp-sources[/:id]` |
  | `POST …/mcp-servers/from-registry` | `POST …/mcp-servers/from-source` |
  | MCP server field `registryId` | `mcpSourceId` |
  | MCP search `scope: "registry"` | `scope: "source"` |
  | capability provider `source: "catalog" \| "registry"` | `origin: "catalog" \| "plugin_source"` |
  | MCP catalog row `source` + `registry` | `origin` + `sourceName` |
  | chat session message `fastPathDecision` | `fastLaneDecision` |

  Error codes follow: `registry.*` → `plugin_source.*` (for example
  `plugin_source.sha256_mismatch`), `registry_install.*` → `source_install.*`
  (`source_install.no_sources`, `source_install.source_unavailable` with `params.sources`),
  `registry_config.*` → `source_config.*`, `mcp_registry_not_found` → `mcp_source_not_found`,
  `mcp_registry_unreachable` → `mcp_source_unreachable`. New audit rows carry
  `plugin_source.create/update/delete` with target `plugin_source:<name>` and
  `mcp_server.source_create/source_delete` with target `mcp-source:<id>`; rows written before
  the update keep their old action and target, so a query over the audit trail has to ask for
  both.
- **Operator UI.** The UI of the same release reads the new routes and fields. An older UI
  calls the old routes and gets `404`; update both together (the release pins the matching
  UI).
- **Chat stream.** The final event carries `fastLaneDecision` instead of `fastPathDecision`
  (`@idaria/channel-sdk`: `FastLaneDecision`, `FastLaneDecisionStep`, `FastLaneDecisionUi`).
  Messages stored before the update are moved: memory migration
  `0003_chat_session_fast_lane_decision.sql` renames the key in every stored web chat, so
  the "how was this decided" detail of old messages stays.
- **Blueprint plugins.** A blueprint (manifest block `blueprint`) that omits the fast lane writes
  `fast_lane` in `blueprint.omits` and `blueprint.omission_reasons`. A manifest that still
  names `fast_path` is not loaded, with a message that names both values
  The previous kernel does not know `fast_lane`, so there is no order that avoids a gap:
  update the kernel, then `@idaria/agent-facilitator` (or your own blueprint plugin) right
  away. Until then the blueprint is not loaded and its agents do not run.
- **Plugins that use the fast lane.** The service is `fastLane@1` (was `fastPath@1`); a
  manifest that lists the old name in `requires`/`optional_requires` no longer resolves it.
  The privacy jobs are `fast-lane-triage`, `learned-fast-lane-example` and
  `fast-lane-answer-cache`.
- **The package `@idaria/fast-path` is 0.8.0, and its exports are renamed.** A plugin that
  imports from the package (it is provided by the kernel, not bundled) finds
  `FAST_LANE_SERVICE`, `createFastLaneService`, `parseFastLaneTools` and
  `parseFastLaneChannels` where it found `FAST_PATH_SERVICE`, `createFastPathService`,
  `parseFastPathTools` and `parseFastPathChannels`; the old exports are gone, with no alias.
  The canvas plugin `@idaria/ui-orchestrator` imports `FAST_PATH_SERVICE` up to and including
  0.8.2. That version does not get as far as the import: it declares `kind: system-module`,
  so the kernel lists it as installed and not started with the code `kind_retired`, and an
  upload or install of it is refused because its `compat.core` (`>=1.139.0 <2.0`) does not
  include `@idaria/plugin-api` 2.0.0. **The canvas is out of service from the kernel update
  until the current `@idaria/ui-orchestrator` is installed**, so install it right after the
  kernel. A plugin of your own that imports the old names and already declares a current
  kind and `compat.core` would fail at its import with `does not provide an export named
  'FAST_PATH_SERVICE'`; rebuild it against 0.8.0 before the update.
- **Decision-model providers** (`decisionModel@1`, for example `@idaria/decision-jev`) see the
  task ids `fast-lane.gate`, `fast-lane.source`, `fast-lane.direct-plan` and
  `fast-lane.turn-gate`. A provider that keys calibration or logging on the old ids
  (`fast-path.*`) has to follow.
- **A hand-edited fast-lane configuration.** If a retired key is written back after the
  update, the kernel moves it again at the next start. Should one reach the plugin anyway, the plugin refuses its activation with the code
  `config_key_retired` and the message `config key 'fast_path_tools' was renamed to
  'fast_lane_tools' …`; chat keeps working without the fast lane until the key is renamed.
- **What keeps its name on purpose:** the plugin id and package `@idaria/fast-path`, the
  memory files `fastpath/plans.json` and `fastpath/answer-cache.json`, the vault owners named
  above, the paths a plugin source serves (`/registry/index.json`,
  `/registry/mcp-catalog.json`, with the key `registry` inside the index) and the hosts
  `registry.idaria.ai` / `hub.idaria.ai`. A self-hosted plugin source needs no change.

## Next release — the code says "agent runtime" and "management layer"; the old word is gone

**Breaking, with no way back by rolling back the image.** The code that runs an agent's turns is
the *agent runtime*; the deterministic layer below it (routing, configuration, memory scoping,
migrations) is the *management layer*. The former word for both is gone as a hard cut: no alias,
nothing is read under two names. The kernel moves its own stored data at boot (core migration
`0162`, routines `0016` and `0017`, a rename of the core migration ledger before it is read, and
a background step for the knowledge graph, see below). These are renames of stored data, not additive migrations: the previous kernel does
not find its ledger, its memory tree or its usage source again. If the update does not come up,
restore the database backup together with the old image. Back up before you update.

**Large knowledge graphs: usage history and old run traces follow after the start, not during
it.** Three stored values of the knowledge graph grow with the instance: `token_usage.source` of
the agent's own loop, the `agentContext` of every top-level tool-call node, and node properties
that hold a file of the private memory tree. The knowledge-graph plugin starts inside a
10-second limit, and rewriting these in one migration took longer than that on a graph of
300,000 tool-call nodes; the plugin would then have failed to start on every boot. So this is
not a migration file. After the plugin is up, the kernel moves the values in the background, in
batches of 2,000 rows, each its own short transaction (300,000 nodes and 300,000 usage rows took
14 seconds on a laptop, the slowest batch 0.2 seconds). A start never waits for it and never
fails with it: an error is logged (`[graph] moving the stored names of the agent runtime did not
finish …`) and the next start continues where rows are left. When a run reaches the end it
records `backfill:agent_runtime_names` in `_graph_migrations`, and later starts do one lookup.
Until then the usage page can list the former source next to `agent-runtime`, and an old run can
show its own tool calls as those of a helper; new rows carry the new value from the first
moment. Only a property whose whole value is such a path is moved; text that quotes a path (a
stored answer) stays as written.

What stays, on purpose: the plugin ids and npm names `@idaria/orchestrator`,
`@idaria/orchestrator-extras` and `@idaria/ui-orchestrator`. They key installed plugins, grants
and the vault scope that holds your provider keys, so nothing you installed or stored under them
moves.

What you must change before you update, and what the kernel moves for you:

- **Environment variables (the kernel refuses to boot while an old one is set, even empty).**
  Rename them in your `.env`, compose file, Key Vault or Fly secrets:

  | Old | New |
  |---|---|
  | `ORCHESTRATOR_MODEL` | `AGENT_RUNTIME_MODEL` |
  | `ORCHESTRATOR_MAX_TOKENS` | `AGENT_RUNTIME_MAX_TOKENS` |
  | `ORCHESTRATOR_MODEL_ROUTING` | `AGENT_RUNTIME_MODEL_ROUTING` |
  | `MULTI_ORCH_MIGRATIONS_DIR` | `CORE_MIGRATIONS_DIR` |

  The refusal reads `Invalid configuration: - ORCHESTRATOR_MODEL: renamed to AGENT_RUNTIME_MODEL …`.
  Check this even if you never set them on purpose: `kernel/.env.example` shipped the first
  three with values, so an `.env` copied from it has them.
- **Config keys of the agent runtime plugin.** The three setup fields of `@idaria/orchestrator`
  lost their prefix:

  | Old | New |
  |---|---|
  | `orchestrator_model` | `model` |
  | `orchestrator_max_tokens` | `max_tokens` |
  | `orchestrator_model_routing` | `model_routing` |

  The kernel wrote these keys itself (the first boot seeds them from the environment), so it
  moves them: before the plugin is activated, a stored old key becomes the new key with the same
  value, and the old key is removed from `installed.json`. A pinned model, the token budget and
  per-turn routing that was switched off survive the update. If a value is already stored under
  the new key, it wins. Nothing reads an old key afterwards: a configuration that is written
  again under an old key (a script, an old admin UI) does **not** stop the kernel, but the agent
  runtime refuses its activation before it publishes anything and is recorded as not started
  with the code `config_key_retired` and a message that names the key to set. Until then no
  agent answers (`chat DISABLED — chatAgent@1 not published`); the admin UI and every other
  route work.
- **Memory seed directory.** The per-agent private memory tree is `/memories/private/<slug>/`
  (was a folder named after the old word). Stored files and their discretion labels are moved by
  migration `0162`. A seed directory (`seed_dir` of `@idaria/memory` or `@idaria/memory-postgres`)
  that still has the old top-level folder is refused when the memory plugin starts, with a
  message naming the folder: rename it to `private/`.
- **A file already at the new path.** If your instance has a memory file under
  `/memories/private/…` with the same path as one under the old tree (possible only if a plugin
  declared a memory tree named `private`), migration `0162` stops and names the file. Move or
  delete one of the two and boot again.

What changes for callers and plugins:

- **HTTP.** `GET …/mcp-orchestrators` is `GET …/mcp-agents` and answers `{ agents: [...] }`;
  `404 orchestrator_not_found` is `agent_not_found`; `503 multi_orchestrator_unavailable` is
  `management_layer_unavailable`; the chat error code `orchestrator_failure` is
  `agent_runtime_failure`; run traces answer `agentToolCalls` instead of `orchestratorToolCalls`.
- **Plugin API (`@idaria/plugin-api` 2.0.0, unreleased).** `RoutineOrchestratorProfile` →
  `RoutineAgentProfile`; `RoutineTarget.orchestratorProfile` → `agentProfile` (stored routine
  targets are rewritten by routines migration `0016`); `RunTrace.orchestratorToolCalls` and
  `RunTraceView.orchestratorToolCalls` → `agentToolCalls`; the documented value of
  `RunToolCall.agentContext` for a top-level tool call is `'agent-runtime'`. Run traces stored
  with a routine run (`routine_runs.run_trace`, returned as stored by the run-detail route) are
  rewritten by routines migration `0017`: the key and the runtime's own `agentContext`.
- **Channel SDK.** `orchestratorToolCalls` on the turn result → `agentToolCalls`.
- **LLM provider API.** The `ModelRole` value `'orchestrator'` is `'agent'`.
- **Services and memory scopes.** The bundled-only service `orchestratorRegistry@1` is
  `agentRuntimeRegistry@1`. The memory scope `orchestrator:<slug>:*` is `private:<slug>:*`
  (`ro:private:<slug>:*` read-only). A plugin manifest that names the old service, scope or a
  literal path under the old tree has to follow.
- **Module paths.** The package directories are `kernel/packages/harness-agent-runtime` and
  `harness-agent-runtime-extras`; the npm names did not change. Deep imports follow the renamed
  files: `@idaria/orchestrator/dist/orchestrator.js` → `…/dist/agentRuntime.js`,
  `…/dist/buildOrchestrator.js` → `…/dist/buildAgentRuntime.js`. Exported symbols:
  `Orchestrator` → `AgentRuntime` (with `…Options`, `…Deps`, `…PluginHandle`, `…Execution`),
  `buildOrchestratorForAgent` → `buildAgentRuntime`, `OrchestratorRegistry` →
  `AgentRuntimeRegistry`, `runMultiOrchestratorMigrations` → `applyCoreMigrations`,
  `OrchestratorMemoryNamespacer` → `AgentMemoryNamespacer`.
- **Usage page and run traces.** Usage rows of the agent's own loop are recorded under the
  source `agent-runtime`; old rows are moved, so the history stays in one line.
- **Database.** The ledger of the core migration series is `_core_migrations`. Anything of yours
  that reads the ledger by name (backup checks, monitoring) has to follow.

What is not rewritten: hash-chained and signed rows (`turn_receipts`, audit checkpoints) keep
what they recorded. Answers stored before the update keep their render-provenance note with the
old prefix; the note is still recognised by its shape and still never shown to a person.

The admin UI (`byte5ai/idaria-admin`) and plugins from the sister repositories follow in their
own releases; update them together with the kernel.

## Next release — "conversation" is "chat" everywhere (wave R3)

**Breaking** for every deployment that sets one of five environment variables, for every
caller of the public API, for every plugin that uses stored chat messages, sending, rosters or
trigger targets, for the operator UI and for scripts that call the operator API. The code now
uses the glossary word **chat** for the place people and agents talk in. Old names are not
aliased: what still carries one is refused by name, or moved once by a migration.

**Back up the database before you update, and do not rely on the automatic rollback.** This
release renames ten tables and their columns (core migration `0161_conversation_to_chat.sql`,
knowledge-graph `0044_conversation_to_chat.sql`, Conductor `0024_conversation_to_chat.sql`,
routines `0015_conversation_to_chat.sql`). The self-updater rolls back images, not migrations:
the previous kernel cannot read the renamed schema. If the update does not come up, restore
the database backup together with the old image.

- **Environment variables (the kernel refuses to boot while an old one is set, even empty).**
  Rename them in your `.env`, compose file, Key Vault or Fly secrets *before* you update:

  | Old | New |
  |---|---|
  | `CONVERSATION_MESSAGES_GRACE_MS` | `CHAT_MESSAGES_GRACE_MS` |
  | `CONVERSATION_MESSAGES_MAX_AGE_DAYS` | `CHAT_MESSAGES_MAX_AGE_DAYS` |
  | `CONVERSATION_MESSAGES_PURGE_INTERVAL_MS` | `CHAT_MESSAGES_PURGE_INTERVAL_MS` |
  | `CONVERSATION_MESSAGES_LISTEN` | `CHAT_MESSAGES_LISTEN` |
  | `CONVERSATION_MESSAGES_RECONCILE_INTERVAL_MS` | `CHAT_MESSAGES_RECONCILE_INTERVAL_MS` |

  The refusal reads `Invalid configuration: - CONVERSATION_MESSAGES_LISTEN: renamed to
  CHAT_MESSAGES_LISTEN…`.

- **Public API.** The optional body field of `POST /api/public/v1/chat` is `chatId`
  (was `conversationId`). The body is strict, so a caller that still sends the old field gets
  `400`. The value keeps its meaning; a thread continued under the same value and key stays
  the same thread.

- **Operator API and plugin routes.** Every JSON field and path parameter follows one rule:
  `conversationId` → `chatId`, `conversation_id` → `chat_id`, `conversationRef` /
  `conversation_ref` → `chatRef` / `chat_ref`, `conversationKey` → `chatKey`. Codes that
  carried the word follow too, among them `chat_busy`,
  `conductor.discussion_chat_busy`, `triggers.chat_unknown`, `unsupported_chat`, `no_chat`,
  `direct_chat` and `not_in_chat`. The memory purge report counts `chatHistoryCount` and
  `chatHistoryDeleted`. Use the operator UI that this release pins; an older UI build sends
  the old fields.

- **Stored configuration.** The disclosure frequency `per_conversation` is `per_chat`. The
  kernel moves a stored value itself (instance configuration at boot, per-agent configuration
  in migration 0161), so the marking you chose stays. A value you set through a script or an
  agent blueprint must be `per_chat` from now on; the old one is not accepted.

- **Database (applied automatically at boot).**

  | Series | Old | New |
  |---|---|---|
  | core | `conversation_message_subscriptions`, `conversation_message_events`, `conversation_process_messages` | `chat_message_subscriptions`, `chat_message_events`, `chat_process_messages` |
  | core | `conversation_reservations`, `conversation_link_requests`, `conversation_team_invites` | `chat_reservations`, `chat_link_requests`, `chat_team_invites` |
  | core | `conversation_agent_presence`, `conversation_room_access`, `observed_conversation_invites` | `chat_agent_presence`, `chat_room_access`, `observed_chat_invites` |
  | knowledge graph | `teams_conversation_refs` | `teams_chat_refs` |
  | all | columns `conversation_id`, `conversation_key`, `conversation_ref`, `channel_conversation_id` | `chat_id`, `chat_key`, `chat_ref`, `channel_chat_id` |
  | core | `memory_purge_audit.conversation_deleted` | `chat_history_deleted` |
  | core | NOTIFY channel `conversation_message_subscriptions_changed` | `chat_message_subscriptions_changed` |

  Constraints, indexes and the event sequence are renamed with their tables. Stored values
  move in the same files: the trigger context kind and target kind `conversation` → `chat`,
  the kernel's trigger events `conversation.message.created`, `conversation.members.added`
  and `conversation.members.removed` → `chat.*`, the paths `ctx.conversationId` and
  `event.conversationId` in stored trigger filters, trigger actions and workflow graphs, the
  targets of execution scopes and authorizations, the context of running workflow runs, and
  the kernel's own delivery references (`{ conversationId }`, `{ kind: "channel", … }`). A
  Bot Framework reference keeps Microsoft's keys (`conversation.id`). Memory keys do not
  change: the hashed tuple of a chat scope keeps its first part, so every existing memory tree
  is found again. Audit rows keep their old action strings.

  Also moved: the `pass` map and the `stepResult.conversationId` filter path of stored workflow
  triggers (Conductor `0024`; a step's own guard keeps its `stepResult` paths), the payload of
  trigger occurrences that wait to fire, the payload of persisted invites, and the key
  `fastLaneDecision` in stored web chats (memory `0003`).

  **Channel plugins: the delivery reference `{ kind: "channel", channelId, conversationId }`
  is rewritten to `chatId` in every place the kernel stores it** (`routines.chat_ref`,
  `agent_triggers.delivery_ref` and `target.ref`, `agent_recipient_grants.delivery_ref`,
  `credential_ask_deliveries.chat_ref`, `conductor_channel_bindings.chat_ref`). A channel plugin
  that writes this shape and reads it back (Slack, Discord, Telegram, WhatsApp, iMessage) must
  read `chatId` from its updated version on; with an older plugin version a migrated reference
  does not parse and proactive delivery to it fails until the plugin is updated. References of
  another shape are the plugin's own and are not touched.

  **Events a plugin emits: the payload key of the chat is `chatId`.** The kernel does not read
  `conversationId`. An event that still carries only the old key is not heard by a hook bound
  to a chat or a meeting (the log names the event and both keys); hooks that are not bound to
  a chat hear it as before.

  Processes that are running during the update keep running: their subscriptions,
  reservations, scopes and workflow runs are moved, not ended. SQL of your own that reads
  these tables (dashboards, exports) must use the new names.

- **Plugins: update them together with the kernel.** A manifest that still names a renamed
  service or blueprint addition is refused at upload, at install and at boot
  (`package.retired_manifest_name`, `install.retired_manifest_name`,
  `manifest_name_retired`), and the message names the new word:

  | Old | New |
  |---|---|
  | `conversationMessages@2` | `chatMessages@2` |
  | `conversationSend@2` | `chatSend@2` |
  | `conversationRosters` | `chatRosters` |
  | `conversationEvents` | `chatEvents` |
  | `conversationContext@1` | `chatContext@1` |
  | `facilitatorConversations@1` | `moderatorChats@1` |
  | blueprint addition `conversation_messages` | `chat_messages` |

  The service majors stay; only the names change. In `@idaria/plugin-api` 2.0.0 the types
  follow (`ChatMessageRecord`, `ChatSendRequest`, `ChatSendService`, `ChatMessagesService`,
  `ChatMessageScope`, `ChatReservation`, `LinkedChatState`, `ChatHistoryTurn`, the field
  `chatId` everywhere, `sendToChat`, `reserveChat`, `releaseChat`, `chatRef`, the card value
  `candidates: 'chat_members'`), and in `@idaria/channel-sdk` `ChatRoster`,
  `ChatRosterMember`, `ChatRosterProvider`, `ChatSendProvider`, `ChatMessageEvent`,
  `ChatMembershipEvent`, `ChatHistoryStore`, `ChatType`, `isGroupChat` and `chatPrincipal`.
  The Teams channel plugin reads `teams_chat_refs`; an older Teams plugin does not start
  against the renamed table. Install the plugin versions released with this kernel version in
  the same maintenance window.

- **No way back without the backup.** A downgrade needs the database snapshot taken before
  the update.

## Next release — the administrator is `admin` in code, routes and stored values

**Breaking** for every client of the kernel API (the admin UI first), for plugin authors, and
for an instance that sets `OPERATOR_TOOLS_DAILY_MODEL_CALLS`. The person who runs an instance
is called the administrator; code, routes, fields, codes and stored values say `admin` where
they said `operator`. The cut is hard: the kernel serves no old path and reads no old name.

- **Update the admin UI together with the kernel** (the pinned UI of the release). An older UI
  calls routes that no longer exist and gets `404` on most pages.
- **Routes.** The session-protected admin API moved from `/api/v1/operator/` to
  `/api/v1/admin/`. The list below is generated from the route definitions of the release
  before and of this one; it is complete for the routes the kernel defines itself, and it
  already contains what the other renames of this release did to a path (the entries above
  and below describe those renames one by one and name the paths as they were then).

<!-- renamed-routes:start (generated with kernel/scripts/http-routes.mjs from main and this release; test/upgradingRenamedRoutes.test.ts checks it) -->
  **Prefix only.** Under these first path segments every route keeps its path and its method;
  only `/api/v1/operator/` became `/api/v1/admin/` (174 routes):

  `agent-teams`, `agents`, `capabilities`, `channels`, `conductors`, `default-agents`, `discretion`, `execution`, `mcp-call-log`, `mcp-grants`, `mcp-oauth-clients`, `mcp-plugin-candidates`, `mcp-servers`, `memory`, `plugin-mcp-grants`, `privacy`, `provenance`, `public-mcp-bindings`, `receipts`, `skills`, `teams`, `triggers`, `turns`, `workforce`.

  **Prefix and name.** These routes changed more than the prefix, because another rename of
  this release touches their path:

  | Before | Now |
  |---|---|
  | `DELETE /api/v1/admin/audience-grants/roles` | `DELETE /api/v1/admin/audience-grants/groups` |
  | `DELETE /api/v1/admin/audience-grants/roles/deny` | `DELETE /api/v1/admin/audience-grants/groups/deny` |
  | `DELETE /api/v1/admin/registries/:name` | `DELETE /api/v1/admin/plugin-sources/:name` |
  | `DELETE /api/v1/operator/agents/:slug/channel-identities/:channelType` | `DELETE /api/v1/admin/agents/:slug/bots/:channelType` |
  | `DELETE /api/v1/operator/agents/:slug/persona-skills/:skillId` | `DELETE /api/v1/admin/agents/:slug/working-modes/:skillId` |
  | `DELETE /api/v1/operator/agents/:slug/room-access/:channelType/:conversationId` | `DELETE /api/v1/admin/agents/:slug/room-access/:channelType/:chatId` |
  | `DELETE /api/v1/operator/agents/:slug/subagents/:id` | `DELETE /api/v1/admin/agents/:slug/helpers/:id` |
  | `DELETE /api/v1/operator/conductors/roles/:key` | `DELETE /api/v1/admin/conductors/groups/:key` |
  | `DELETE /api/v1/operator/mcp-registries/:id` | `DELETE /api/v1/admin/mcp-sources/:id` |
  | `GET /api/v1/admin/registries` | `GET /api/v1/admin/plugin-sources` |
  | `GET /api/v1/operator/agents/:slug/archetype-settings` | `GET /api/v1/admin/agents/:slug/blueprint-settings` |
  | `GET /api/v1/operator/agents/:slug/channel-identities` | `GET /api/v1/admin/agents/:slug/bots` |
  | `GET /api/v1/operator/agents/facilitation-engine` | `GET /api/v1/admin/agents/moderation-engine` |
  | `GET /api/v1/operator/archetypes` | `GET /api/v1/admin/blueprints` |
  | `GET /api/v1/operator/conductors/roles` | `GET /api/v1/admin/conductors/groups` |
  | `GET /api/v1/operator/mcp-orchestrators` | `GET /api/v1/admin/mcp-agents` |
  | `GET /api/v1/operator/mcp-registries` | `GET /api/v1/admin/mcp-sources` |
  | `GET /api/v1/operator/mcp-registries/:id/catalog` | `GET /api/v1/admin/mcp-sources/:id/catalog` |
  | `PATCH /api/v1/admin/registries/:name` | `PATCH /api/v1/admin/plugin-sources/:name` |
  | `PATCH /api/v1/operator/agents/:slug/subagents/:id` | `PATCH /api/v1/admin/agents/:slug/helpers/:id` |
  | `PATCH /api/v1/operator/conductors/roles/:key` | `PATCH /api/v1/admin/conductors/groups/:key` |
  | `POST /api/v1/admin/audience-grants/roles` | `POST /api/v1/admin/audience-grants/groups` |
  | `POST /api/v1/admin/audience-grants/roles/deny` | `POST /api/v1/admin/audience-grants/groups/deny` |
  | `POST /api/v1/admin/registries` | `POST /api/v1/admin/plugin-sources` |
  | `POST /api/v1/admin/skills/:skillId/promote` | `POST /api/v1/admin/skill-promotions/:skillId/promote` |
  | `POST /api/v1/install/registry/:id` | `POST /api/v1/install/source/:id` |
  | `POST /api/v1/operator/agents/:slug/persona-skills` | `POST /api/v1/admin/agents/:slug/working-modes` |
  | `POST /api/v1/operator/agents/:slug/room-access/:channelType/:conversationId/refresh` | `POST /api/v1/admin/agents/:slug/room-access/:channelType/:chatId/refresh` |
  | `POST /api/v1/operator/agents/:slug/subagents` | `POST /api/v1/admin/agents/:slug/helpers` |
  | `POST /api/v1/operator/conductors/roles` | `POST /api/v1/admin/conductors/groups` |
  | `POST /api/v1/operator/conductors/roles/:key/holders` | `POST /api/v1/admin/conductors/groups/:key/members` |
  | `POST /api/v1/operator/mcp-registries` | `POST /api/v1/admin/mcp-sources` |
  | `POST /api/v1/operator/mcp-servers/:id/tools/:toolName/verdict/ack` | `POST /api/v1/admin/mcp-servers/:id/tools/:toolName/verdict/acknowledgement` |
  | `POST /api/v1/operator/mcp-servers/from-registry` | `POST /api/v1/admin/mcp-servers/from-source` |
  | `POST /api/v1/operator/skills/:id/verdict/ack` | `POST /api/v1/admin/skills/:id/verdict/acknowledgement` |
  | `POST /api/v1/store/plugins/:id/verdict/ack` | `POST /api/v1/store/plugins/:id/verdict/acknowledgement` |
  | `PUT /api/v1/operator/agents/:slug/archetype-settings` | `PUT /api/v1/admin/agents/:slug/blueprint-settings` |
  | `PUT /api/v1/operator/agents/:slug/channel-identities/:channelType` | `PUT /api/v1/admin/agents/:slug/bots/:channelType` |
  | `PUT /api/v1/operator/mcp-servers/:id/delegation` | `PUT /api/v1/admin/mcp-servers/:id/sign-in-mode` |
<!-- renamed-routes:end -->

  What did not move:
  - **The MCP OAuth callback stays** `/api/v1/operator/mcp-oauth/callback`. It is the redirect
    URI registered at the authorization servers of your MCP servers and possibly in
    `MCP_OAUTH_REDIRECT_URI`. Nothing to change there.
  - **The bearer-token endpoints under `/api/admin`** (`run-trace`, `security/screening` and
    the others) are a different surface and did not change.
  - **Skill promotion** was already under `/api/v1/admin/skills` and moved to
    `/api/v1/admin/skill-promotions` (in the table), because `/api/v1/admin/skills` is now the
    skill management that was `/api/v1/operator/skills`.

- **Environment.** `OPERATOR_TOOLS_DAILY_MODEL_CALLS` is `ADMIN_TOOLS_DAILY_MODEL_CALLS`. The
  kernel refuses to start while the old name is set and names both in the message. Rename the
  variable before the update.
- **Stored data is moved for you.** Core migration 0160 renames the send log table
  `operator_direct_sends` to `admin_direct_sends` and rewrites the stored values listed below.
  At start, before plugins load, the kernel rewrites `installed.json` (`origin: "operator"`,
  and the setting `ai_disclosure_operator_note` of the agent runtime, whose text is kept under
  `ai_disclosure_admin_note`). The UI preferences file `operator.json` of each user is moved to
  `admin.json` on first use, and the avatar path in stored web chats is moved when the chats
  are first listed.
- **What is deliberately not rewritten:** rows of the audit trail (`admin_audit`) and of
  workflow run steps keep the values they were written with (`operator_cancel`,
  `operator_override`, audit action names with the prefix `operator_`); new rows carry the new values. Privacy receipts are signed and
  keep their keys `operatorClearedFields` and `reason: "operator_setting"`, for old and new
  receipts alike.
- **A rollback of the kernel** to the release before is not supported after migration 0160 ran:
  the older kernel finds neither the table nor the values it writes. Restore the database
  backup taken before the update if you have to go back.
- **API: fields, values and codes that changed.**

  | Where | Before | Now |
  |---|---|---|
  | refusal when the session accessor is missing (HTTP 503) | `operator_auth.unavailable` | `admin_session.unavailable` |
  | request header of an administrator job | `x-idaria-operator-job` | `x-idaria-admin-job` |
  | `context_kind` of a model work run | `operator_job` | `admin_job` |
  | room access: `how`, and the field naming who granted it | `operator` | `admin` |
  | privacy field classification, `decision_basis` | `operator_override` | `admin_override` |
  | trigger `pause_reason` | `operator` | `admin` |
  | plugin `install_origin` / `origin` | `operator` | `admin` |
  | workflow run step `actor` | `operator_cancel`, `operator_override` | `admin_cancel`, `admin_override` |
  | HTTP error codes of the agent routes | `operator_agents.…` | `admin_agents.…` |
  | audit actions with the prefix (new rows) | `operator_…` | `admin_…` |
  | capability grant source, refusal | `operator_grant`, `denied_by_operator` | `admin_grant`, `denied_by_admin` |
  | AI disclosure in answers and channel payloads | `operatorNote`, `source: "operator"` | `adminNote`, `source: "admin"` |
  | setting of the agent runtime | `ai_disclosure_operator_note` | `ai_disclosure_admin_note` |

  A client that matches a value not in this table and containing `operator` should expect
  `admin` in its place; the OpenAPI document of the release is the reference.
- **Plugin authors: manifest.** `listing.setup_profile.audience: operator` is `admin`, and the
  kernel services `operatorJobs@1` and `operatorDirectSend@1` are `adminJobs@1` and
  `adminDirectSend@1` in `requires` / `optional_requires`. A manifest that still uses an old
  name is refused at load with a message naming the new one; the plugin is listed as installed
  and not started until its updated version is installed.
- **Plugin authors: `@idaria/plugin-api`.** `ctx.operatorAuth` is `ctx.adminSession`
  (`AdminSessionAccessor`, `AdminPrincipal`, `AdminAuditEntry`); `OperatorJob*` is `AdminJob*`
  (`AdminJobsService`, `ADMIN_JOBS_SERVICE_NAME`); `OperatorDirectSend*` and
  `OPERATOR_DIRECT_SEND_*` are `AdminDirectSend*` and `ADMIN_DIRECT_SEND_*`;
  `OperatorClearedFieldEntry` is `AdminClearedFieldEntry`. The receipt keys named above keep
  their spelling. A plugin built against the old names does not compile against this release
  and has to be rebuilt.
- **Hub.** A registry entry whose setup profile still says `audience: operator` is listed
  without its setup profile until the hub serves `admin`.
- **Texts.** German texts that said "Betreiber" say "Administrator"; English texts say
  "administrator". Adjust log filters and tests that match the old wording.

## Next release — the plugin kind `system-module` is now `system-function` (ADR 0459)

**Breaking** for an instance that has a system function installed that is not built in (the
Dev Platform `@idaria/dev-platform`, the UI orchestrator `@idaria/ui-orchestrator`, or one of
your own), for plugin authors who declare `kind: "system-module"`, and for every client that
matches one of the codes below. The built-in system functions (agent runtime, fact check, fast
lane, plan runner, memory, knowledge graph) are renamed with the kernel and need nothing.

- **There is a gap, and it is accepted.** The old kernel only knows `system-module`, the new
  one only `system-function`; no plugin version runs on both. After the kernel update an
  installed plugin that still declares `system-module` does not start. The store lists it as
  installed and not started, with the code `kind_retired` and a message that names
  `system-function`. Without the UI orchestrator the canvas in the web chat does not answer
  until its current version is installed.
- **Right after the update**, install the current version of each such plugin from the store,
  or upload it. The plugin starts in the same step, without a restart. Configuration and
  secrets are taken over; grants and access-scope bindings stay for everything both versions
  declare, and the update asks for confirmation when the current version declares more, as
  every update does. If the old manifest cannot be read at all, the grants of the plugin are
  removed and have to be given again.
- **The hub must serve the new kind.** The kernel drops a registry entry whose kind it does
  not know. A hub that still lists a version as `system-module` shows no update for it; upload
  the package instead.
- **Operator UI.** Update the UI together with the kernel (the pinned UI of the release). An
  older UI does not recognise the install confirmation below and files the kind under its
  fallback group.
- **A rollback of the kernel** to the release before brings the same gap in the other
  direction: a plugin already updated to `system-function` is an unknown kind there and has to
  be replaced by its older version. There is no database migration in this change.
- **Upload and install** of a package of kind `system-module` answer
  `422 package.retired_kind` and `422 install.retired_kind` with the kind in `params.kind` /
  `details.kind`. An uploaded one under the id of a built-in plugin blocks that id until it is
  uninstalled, as described for `extension` below.
- **API: values and codes that changed.** No route path and no request field changed.

  | Where | Before | Now |
  |---|---|---|
  | `kind` in store and catalog responses, `plugins[].kind` of `GET /admin/domains` | `system-module` | `system-function` |
  | install refusal, HTTP 409 (`details.kind` likewise) | `install.system_module_confirmation_required` | `install.system_function_confirmation_required` |
  | update confirmation, `details.reasons[]` | `becomes_system_module` | `becomes_system_function` |
  | refusal of `agentEnvelope@1` | `agent_envelope.not_system_module` | `agent_envelope.not_system_function` |
  | refusal of `operatorJobs@1` / `modelPassthrough@1` | `model_passthrough.not_system_module` | `model_passthrough.not_system_function` |
  | store record of a package that still declares the old kind | — | `retired_kind: "system-module"`, `kind: "system-function"` as the listing value |

- **Logs.** Kernel lines that said `system module '…'` and `system-module scopes` say
  `system function '…'` and `system-function scopes`. Adjust log filters that match them.
- **Plugin authors:** declare `kind: "system-function"`. Nothing else in the manifest and no
  symbol of `@idaria/plugin-api` changes; the services `agentEnvelope@1`, `modelPassthrough@1`
  and `ctx.tools.invoke(..., { agentId })` keep their names (`operatorJobs@1` is `adminJobs@1`,
  see the admin section). A plugin
  that matches the two refusal codes above follows them.
- **No environment variable, config key or database column** carries the old name; nothing to
  change there.

## Next release — "sub-agent" is "helper" everywhere; plugin-api 2.0.0 (ADR 0462)

**Breaking** for every deployment that sets one of five environment variables, for every
plugin, for the operator UI and for scripts that call the operator API. The code now uses the
product word **helper** for what one agent runs inside itself. Old names are not aliased: what
still carries one is refused by name.

**Back up the database before you update, and do not rely on the automatic rollback.** This
release renames a table and a column (core migration `0153_agent_helpers.sql`,
knowledge-graph migration `0042_helper_usage_source.sql`). The self-updater rolls back images,
not migrations: the previous kernel cannot read the renamed schema and fails on every agent
graph read. If the update does not come up, restore the database backup together with the old
image.

- **Environment variables (the kernel refuses to boot while an old one is set, even empty).**
  Rename them in your `.env`, compose file, Key Vault or Fly secrets *before* you update:

  | Old | New |
  |---|---|
  | `SUB_AGENT_MODEL` | `HELPER_MODEL` |
  | `SUB_AGENT_MAX_TOKENS` | `HELPER_MAX_TOKENS` |
  | `SUB_AGENT_MAX_ITERATIONS` | `HELPER_MAX_ITERATIONS` |
  | `SUB_AGENT_EFFORT` | `HELPER_EFFORT` |
  | `LONG_RUNNING_SUBAGENT_TOOLS` | `LONG_RUNNING_HELPER_TOOLS` |

  The refusal reads `Invalid configuration: - SUB_AGENT_MODEL: renamed to HELPER_MODEL (ADR 0462)…`.
  Check this even if you never set them on purpose: `kernel/.env.example` shipped
  `SUB_AGENT_MODEL`, `SUB_AGENT_MAX_TOKENS` and `SUB_AGENT_MAX_ITERATIONS` with values, so an
  `.env` that was copied from it has all three.
- **Orchestrator config key.** A stored `sub_agent_model` in the configuration of
  `@idaria/orchestrator` does **not** stop the kernel (it is not an environment variable; a
  plugin that fails to start never stops the boot). What happens instead: the kernel starts,
  the agent runtime refuses its activation before it publishes anything, and the plugin is
  recorded at once as not started with the code `config_key_retired` and the message
  `config key 'sub_agent_model' was renamed to 'helper_model' (ADR 0462). Set 'helper_model'
  and remove 'sub_agent_model' from the configuration of @idaria/orchestrator`. Until then
  no agent answers: the log says `chat DISABLED — chatAgent@1 not published`, the Operator
  UI and every other route work. Set `helper_model`, remove the old key from the stored
  configuration and restart; the kernel checks again at every start and the plugin runs as
  soon as the key is gone. No manifest ever declared the key and no screen writes it, so
  only a hand-edited configuration is affected.
- **Plugins: `@idaria/plugin-api` is 2.0.0.** This kernel installs or updates a plugin only if
  its `compat.core` admits 2.x (`">=2.0 <3.0"`); the usual `">=1.0 <2.0"` is refused with
  `409 package.incompatible_core`. Installed plugins keep running. Update every plugin from the
  Hub after the kernel update, and rebuild your own:
  - renamed types: `LocalSubAgentTool`, `LocalSubAgentToolSpec`, `LocalSubAgentToolResult` →
    `LocalHelperTool`, `LocalHelperToolSpec`, `LocalHelperToolResult`; `SubAgentNode` →
    `HelperNode`; `AgentGraph.subAgents` → `helpers`; `ToolGrantNode.subAgentId` → `helperId`;
    `EdgeKind 'subagent'` → `'helper'`; `PrivacySubAgentResultV4Request` →
    `PrivacyHelperResultV4Request`; `PrivacyGuardService.subAgentResultV4` → `helperResultV4`.
  - removed: `ctx.subAgent`, `SubAgentAccessor` and its four error classes, and the manifest
    permission `permissions.subAgents`. A manifest that still declares the permission is not
    loaded. Remove the key.
  - an archetype plugin lists the omission `helper` instead of `sub_agent` in `archetype.omits`
    and `archetype.omission_reasons` (`@idaria/agent-facilitator` needs the matching release).
    A manifest that still names `sub_agent` is not loaded either.
  - **What you see for such a manifest** (the same for the renamed words of ADR 0460 and
    ADR 0461 below). The message always names the key or value and what to write instead:

    | Where | Answer |
    |---|---|
    | upload of the package | `422 package.retired_permission` (the removed permission) or `422 package.retired_manifest_name` (a renamed word), with `details.field` and `params.field`, `params.name`, `params.renamed_to` |
    | install from the store | `422 install.retired_permission` / `422 install.retired_manifest_name`, the same fields under `details` |
    | a plugin that is already installed, at every start | the kernel log says `[catalog] skipped <path>: plugin '<id>' is not loaded: …` and `[plugins] '<id>' is installed, but its manifest still uses a name this kernel no longer reads: …`; the plugin is not started and its registry entry is `errored` with the code `manifest_name_retired` and the same message |

    **Check your installed plugins before you update.** An installed plugin with such a
    manifest does not run after the update and is missing from the store list (the kernel
    keeps no store record of a package whose manifest it does not read; the kernel log is
    where you find it). Upload a version with the corrected manifest: it starts in the same
    step, without a restart, and keeps the stored configuration. A plugin that was inactive
    stays inactive.
  - `@idaria/llm-provider-api` 0.2.0: the `ModelRole` value `'subagent'` is `'helper'`.
    `@idaria/channel-sdk` 0.5.0 peers on `@idaria/plugin-api ^2.0.0`; the run-trace field
    `RunAgentInvocation.internalHelper` is `helper`.
- **Operator API** (the operator UI of the same release follows; update both together):
  - routes `POST /api/v1/operator/agents/:slug/subagents` and `PATCH`/`DELETE …/subagents/:id`
    are `…/helpers` and `…/helpers/:id`; the error code `subagent_not_found` is
    `helper_not_found`;
  - graph and grant payloads: `subAgents` → `helpers`, `subAgentId` → `helperId`,
    `subAgentName` → `helperName`, `sub_agent_id` → `helper_id`, node and edge ids
    `subagent:<uuid>` → `helper:<uuid>`, and the values of `kind`, `holderKind` and
    `caller_kind` `'subagent'` → `'helper'`.
- **Stored data** is moved by the migrations: `mcp_call_log.caller_kind`, `tasks.kind`
  (`subagent.<name>` → `helper.<name>`), `token_usage.source` (`sub-agent …` → `helper …`, so
  the usage page keeps one history per helper) and the privacy pseudo-tool `sub-agent` →
  `helper`. **Not moved:** rows of the admin audit log keep the action `agent.subagent_change`
  and the target `subagent:<id>`; new rows say `agent.helper_change` and `helper:<id>`. A
  report that filters the audit log by action has to name both.
- **Privacy guard setting `non_personal_fields`.** An entry that names the pseudo-tool
  explicitly (`sub-agent:<field>`) has to be rewritten to `helper:<field>`; the kernel does not
  edit plugin configuration.
- **What the model sees** changes once: tool descriptions and refusal notices say "helper"
  ("Helfer" in German prompts). The `ask_<name>` tools of your helpers keep their names; only
  the fallback for a helper whose name has no letter or digit is now `ask_helper`.
- **Log lines** start with `[helper <name>]` and `[cli-helper <label>]`; adjust log filters
  and alerts that match the old prefixes.

## Next release — the people-group `role` is `group`, its people are `members` (ADR 0463)

**Breaking**, with **no rollback**. A named set of people (who may approve a step, who may
reach an agent, who an access scope is bound to) was called a *role* in routes, fields, stored
data and the plugin contracts, and its people *holders*. It is a *group* with *members* now,
everywhere. The old names are not read any more; there is no alias.

- **Back up the database first.** Two migrations run at boot: core `0154_group_principals.sql`
  and Conductor `0023_groups.sql`. They rename tables and columns and rewrite stored values.
  After them an older image cannot run on this database: it looks for `conductor_roles` and
  `audience_role_grants` and does not read `group:` principals. Admin → Update can put the
  previous image back, but not the previous schema. To go back, restore the backup.
- **A workflow with the slug `groups` is renamed by the update.** `/conductors/groups` is a
  reserved path now, and no version can change a slug by hand, so the Conductor migration
  does it: a live workflow with that slug (in any case, `Groups` too) becomes
  `groups-workflow`, or `groups-workflow-2`, `-3`, … if that is taken. Its versions, runs,
  schedules and incidents stay with it, and workflow triggers of other workflows that name
  it are rewritten to the new slug. A workflow that was removed keeps its slug and is not
  touched. **To find out whether it happened,** look for this line in the kernel log of the
  first start after the update:
  `[conductor] migration 0023_groups.sql: conductor.reserved_slug_renamed: workflow <id> had the slug "groups" … Its slug is now "groups-workflow"`,
  or look for `groups-workflow` in the workflow list. **What you have to change:** everything
  outside the kernel that addresses the workflow by its slug, that is bookmarks, scripts and
  callers of `…/conductors/groups/…` and of its webhook address. The slug `roles` is free
  again.
- **Update the Operator UI together with the kernel.** The release pins a matching UI. An older
  UI gets 404 on the group routes and its saves of availability and access-scope bindings are
  refused.
- **Nothing to change in env variables or config.** No variable carried the term.

What changed for scripts and integrations that call the API:

| Before | Now |
|---|---|
| `GET/POST /api/v1/operator/conductors/roles` → `{ roles }` | `…/conductors/groups` → `{ groups }` |
| `PATCH/DELETE …/conductors/roles/:key` → `{ role }` | `…/conductors/groups/:key` → `{ group }` |
| `POST …/conductors/roles/:key/holders` with `{ holderId, action }` → `{ holders }` | `…/conductors/groups/:key/members` with `{ memberId, action }` → `{ members }` |
| error codes `conductor.role_*`, `conductor.roles_failed` | `conductor.group_*`, `conductor.groups_failed` |
| `GET /api/v1/admin/audience-grants` → `{ direct, roles, denials: { direct, roles } }`, rows with `roleKey` | `{ direct, groups, denials: { direct, groups } }`, rows with `groupKey` |
| `POST/DELETE /api/v1/admin/audience-grants/roles`, `…/roles/deny` with `{ roleKey, capability }` | `…/audience-grants/groups`, `…/groups/deny` with `{ groupKey, capability }` |
| principal `role:<key>` in agent availability and access-scope bindings | `group:<key>` |
| workflow graph `human.principal.kind: "role"` | `"group"` |
| template `slots.roles`, placeholder `slot:role:<key>`, instantiate bindings keyed `roles` | `slots.groups`, `slot:group:<key>`, `groups` |
| `GET …/conductors/awaits/pending` → `principalKind: "role"` | `"group"` |
| run error code `no_role_holder`, validation code `unknown_role_ref` | `no_group_member`, `unknown_group_ref` |
| audit actions `conductor.role_created/_updated/_deleted`, `conductor.role_holders_change`, target `conductor-role:<key>` | `conductor.group_created/_updated/_deleted`, `conductor.group_members_change`, `conductor-group:<key>` |

- **Stored data is migrated for you:** groups and their members, audience grants and denials
  of a group, `role:<key>` principals of availability and access-scope bindings, the kind of a
  credential owner or grantee, waiting human steps, the graphs of published workflows and
  drafts, and stored template manifests. Group keys keep their spelling and case.
- **The audit trail is not rewritten.** Rows written before the update keep
  `conductor.role_*` and `conductor-role:<key>`; rows written after it use the new names. A
  filter or export over `admin_audit` has to know both.
- **A graph or template in the old spelling is refused by name.** Publishing or importing one
  answers `retired_principal_kind` (a principal of kind `role` or a `slot:role:` placeholder)
  or `template_retired_slot_kind` (`slots.roles`), with what to write instead. A principal
  `role:<key>` in a request is refused as an invalid principal.
- **Plugins.** A plugin that ships Conductor templates in the old spelling fails to register
  them with the codes above. A plugin that calls the targeted send addresses a group as
  `group:<key>` and reads `resolution: { kind: 'group', members, partial }` and the diagnostics
  `group_resolution_unavailable`, `group_has_no_members`, `group_resolution_partial`. A channel
  plugin built against `@idaria/channel-sdk` must be rebuilt: `Principal` carries `groupKey`,
  `RoleSource*` is `GroupSource*`, `RoleHolder*` is `GroupMember*`, `GrantStore.roleGrants` is
  `groupGrants`. The dev-platform tables follow too: `dev_repos.approver_group_key`,
  `dev_job_gates.principal_kind = 'group'`.
- **The word `holder` stays for an approval step.** A waiting step still has holders
  (`resolvedHolders`, `not_a_holder`): the people who may answer it, whether they come from a
  group or are named directly.

## Next release — the plugin kind `extension` is gone (ADR 0458)

**Breaking** for an instance that still has a plugin version of kind `extension` installed,
and for plugin authors who still declare it.

- **Check before you update.** Since v0.210.0 an installed package of kind `extension` kept
  running as legacy, read as a system function (then called system module). That ends: the kernel no longer knows the kind.
  Such a plugin does not start after the update. The store still lists it, as installed and
  not started, with the code `kind_retired` and a message that names the kind to update to. If it is one of the model
  plugins (`idaria-llm-anthropic`, `-openai`, `-mistral`, `-minimax`, `-ollama`,
  `-seibertgpt`), the instance has no model until you install its current version.
  On the plugin page these plugins carry the "Legacy" chip (as do plugins of kind `agent`,
  which this change does not touch). Update each model plugin of kind `extension` to its
  current version (kind `model`) **before** you update the kernel. The Dev Platform and the UI
  orchestrator are system functions: their current version declares `system-function`, which
  only the new kernel knows, so they are updated right **after** the kernel update (see "the
  plugin kind `system-module` is now `system-function`" above). Configuration, secrets and
  grants stay.
- **After the update**, a plugin that was missed is repaired the same way: install the
  current version from the store, or upload it. The plugin starts in the same step, without
  a restart. Configuration and secrets are taken over. Grants (kernel capabilities, direct
  messages, MCP tools) and access-scope bindings stay for everything both versions declare;
  what only the current version declares is asked for again, and the update asks for
  confirmation in that case, as every update does. One exception: if the old package's
  manifest cannot be read at all, the kernel cannot compare the two versions and removes
  every grant and binding of the plugin; give them again on the plugin's page.
- **An uploaded package of kind `extension` under the id of a built-in plugin** blocks that
  id: neither it nor the built-in plugin starts, and the plugin shows `kind_retired`. This can
  only happen if the id was uploaded before it became built-in or with
  `PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1`. To get the built-in plugin back:
  1. Note the plugin's settings. The uninstall removes its configuration, secrets and grants,
     and the built-in plugin starts with its defaults.
  2. Uninstall the plugin. If other installed plugins depend on it, the uninstall is refused
     with 409 `install.has_dependents`; uninstall those first.
  3. Remove the package in the store ("remove package", `DELETE /packages/:id`). The
     uninstall alone leaves the package in place and the id stays blocked, also after a
     restart. Removing it while the plugin is installed is refused with 409
     `package.still_installed`.
  4. Install the built-in plugin from the store, or restart the kernel, then enter the
     settings and give the grants again.
  Uploading a current version instead is not possible under such an id
  (`package.id_conflict_bundled`) unless `PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1` is set.
- **A plugin of kind `extension` that was inactive** (a second embedding or transcription
  provider that was switched off) stays inactive. The store shows it with `kind_retired`
  like the others; installing the current version updates it and does not start it.
- **A plugin of kind `extension` that was already blocked or failed for another reason**
  (for example `provider_conflict`, or three failed starts) keeps that error. Installing the
  current version updates it; it starts once that other cause is resolved, as before.
- **Upload and install** of a package of kind `extension` still answer
  `422 package.retired_kind` and `422 install.retired_kind` (with the kind in `params.kind` /
  `details.kind`); the message now names the kinds to declare instead.
- **Store.** A hub version of kind `extension` is no longer listed. It used to appear as
  `incompatible`.
- **API.** `kind` in the store and catalog responses and in `GET /admin/domains` is never
  `"extension"` any more. A store record of such a package carries `retired_kind:
  "extension"` instead; its `kind` is `system-function` and only places the record in the list.
- **Network sandbox.** Only a plugin of kind `model` counts as a model plugin. A manifest
  with an `llm_provider:` block and another kind no longer does: its calls to model
  endpoints are refused and its hosts are not treated as model endpoints. Declare `model`.
- **Plugin authors:** declare `model` (a model provider) or `system-function` (infrastructure
  of idaria). Kind `agent` is unchanged: still retired, still read.

## Next release — persona skills are working modes, persona is personality (ADR 0460, ADR 0461)

**Breaking** for every client of the operator API that reads or writes working modes, an
agent's identity, agent templates or a workforce plan, and for plugin authors whose manifest
names the old words. The kernel accepts no old name as an alias.

- **No rollback across this release.** Migrations `0151` and `0152` rename the table
  `agent_persona_skills` to `agent_working_modes` and the column `agent_identities.persona` to
  `personality`. If the update is rolled back to an older image afterwards (the self-updater
  does that when the health gate fails), the older kernel cannot read the schema: it fails on
  every config load and every identity read. Update forward again.
- **Update the Operator UI with the kernel.** It has to be a version that uses the new names.
  An older UI build against this kernel cannot attach working modes, and its identity
  saves are refused (`400 identity_field_renamed`) as long as it sends `persona`.
- **Check your plugins before you update.** A manifest that still uses an old word is
  rejected when the kernel loads it, and the plugin does not start:
  - an archetype plugin with `archetype.omits: [persona_skill]` or a key `persona_skill`
    under `archetype.omission_reasons`: write `working_mode`;
  - a plugin whose `agent_templates[]` entries carry `persona:`: write `personality:`.
  Upload answers `422 package.retired_manifest_name`, install
  `422 install.retired_manifest_name`, and a plugin that is already installed is recorded as
  not started with the code `manifest_name_retired` and named in the kernel log at every
  start; each names the word and what to write instead (the table in the helper entry above
  lists the fields and says where to look). No plugin shipped with idaria uses either.
- **Every agent's system prompt changes once.** The section tag is `<personality>` instead of
  `<persona>`. The kernel recompiles the stored prompts when it starts; nothing has to be
  saved again.
- **Routes.** `POST /api/v1/operator/agents/:slug/persona-skills` and
  `DELETE …/persona-skills/:skillId` are now `…/working-modes` and `…/working-modes/:skillId`.
- **Fields and values that changed name:**

  | Where | Old | New |
  |---|---|---|
  | `GET /api/v1/operator/agents/:slug/graph` | `agent.personaSkillIds` | `agent.workingModeIds` |
  | same, edges | `kind: "persona_skill"`, id `persona_skill:<agent>:<skill>` | `kind: "working_mode"`, id `working_mode:<agent>:<skill>` |
  | `409 facilitator_omission`, manifest `archetype.omits` | `persona_skill` | `working_mode` |
  | `GET`/`PUT /api/v1/operator/agents/:slug/identity` | `persona`, `persona_baseline` | `personality`, `personality_baseline` |
  | `422 facilitator_contract_violation` | paths `persona.axes.<axis>`, `persona.custom_notes`; rules `persona_axis_above_bound`, `persona_axis_below_bound` | `personality.axes.<axis>`, `personality.custom_notes`; `personality_axis_above_bound`, `personality_axis_below_bound` |
  | agent templates (list, prefill, export, manifest) | `persona` | `personality` |
  | workforce plan | `agents[].persona`, `agents[].replace_persona_notes`, change fields `persona`, `persona_notes` | `agents[].personality`, `agents[].replace_personality_notes`, `personality`, `personality_notes` |
  | package upload, install | `422 package.persona_declared`, `422 install.persona_declared` | `422 package.identity_declared`, `422 install.identity_declared` |
  | admin audit action (new rows) | `agent.persona_skill_change` | `agent.working_mode_change` |

- **Audit history is not rewritten.** Rows of the admin audit log and the builder audit log
  written before the update keep their old action names.
- **A workforce plan drafted before the update** carries the old keys and is rejected. Ask
  for the plan again.
- **Plugin manifests still must not declare** `persona`, `speaker`, `personality` or
  `system_prompt` at the top level or under `identity`. That rule is unchanged; only its error
  code says `identity_declared` now.
- **No environment variable and no config key changes.**
- **Importers of `@idaria/orchestrator`:** `PersonaSkillRow` → `WorkingModeLinkRow`,
  `OrchestratorPersonaSkill` → `OrchestratorWorkingMode`, `personaSkillsFor` →
  `workingModesFor`, `inferPersonaFamily` → `inferPersonalityFamily`, `PersonaModelFamily` →
  `PersonalityModelFamily`, `UNKNOWN_PERSONA_FAMILY` → `UNKNOWN_PERSONALITY_FAMILY`,
  `CLAUDE_PERSONA_TIERS` → `CLAUDE_PERSONALITY_TIERS`, `VENDOR_PERSONA_FAMILIES` →
  `VENDOR_PERSONALITY_FAMILIES`. `@idaria/plugin-api` and `@idaria/channel-sdk` export nothing
  that changed.

## Next release — a failed workflow action takes its fallback; unattended failures open an incident (ADR 0419)

- **Behaviour change for existing workflows.** An `action` step that **throws** (an MCP call
  that answers `auth_required`, `failed`, `tool_error`, `blocked`, `input_required` or
  `outcome_unknown`, a plugin action that throws, an action the host cannot run, a step
  timeout) now takes the step's `fallbackTransitionId` when it declares one, exactly like an
  unmet postcondition. Until now such a run ended `failed` at that step, whatever the graph
  said. Affected are only action steps **with** a fallback; check those workflows: their
  error path now also runs when the action itself fails, and the run can end `completed`.
  The failed step's result is `{ ok: false, error: { code, category, message } }`, so the
  error path can branch on `steps.<id>.error.category` (for example `auth`); `message` is the
  kernel's fixed sentence for the code, the service's own text is only on the step row (run
  trace) and in the server log. Agent steps are
  unchanged: a failed turn still fails the run. A fallback that leads back to the same action is
  bounded: the third throw of a step ends the run `failed`. Retrying over the fallback is safe
  only for an idempotent action; after `action_outcome_unknown` the call may already have
  taken effect.
- **Plugin authors.** A deterministic action can name its cause by throwing plugin-api's
  `ConductorActionError` with `code` `auth_required`, `unreachable`, `refused` or `tool_error`
  (`@idaria/plugin-api`, from this release); the kernel reads it by `name` and `code` and keeps
  its sentence only when it is one plain line (ADR 0406). Any other throw is recorded as
  `action_plugin_error`.
- **New run error codes.** `error_code` of runs and steps can now be `action_auth_required`,
  `action_unreachable`, `action_outcome_unknown`, `action_refused`, `action_tool_error`,
  `action_plugin_error`, `action_result_invalid` (ADR 0417; all instead of `effect_threw` for
  these actions) and `start_failed`. Their messages on the step row and the incident are bounded
  like a channel plugin's failure text (ADR 0406: one line, 300 characters, the kernel's
  sentence in place of anything exception-shaped or carrying a URL or credential). `webhook.post` throws keep
  `effect_threw`. A reader that switches on `error_code` should add them; an unknown code is
  still read as "cause not recorded".
- **Incidents.** Conductor migration `0017_workflow_incidents.sql` (applied at boot) adds
  `conductor_workflow_incidents`. A non-manual run of a library workflow that fails, or
  completes only through a failed action's fallback, opens one incident per workflow; so does
  a scheduled start that fails before a run exists. The next clean run closes it. Each
  incident names the failed step and action (`stepId`, `actionId`, and `mcpServerId` for an
  MCP action). Resolved incidents are deleted 90 days after they were resolved.
  `GET /api/v1/operator/conductors` now carries `incident` (or `null`) on every workflow;
  new are `GET /api/v1/operator/conductors/incidents` and
  `POST /api/v1/operator/conductors/:slug/incident/acknowledge` (admin audit
  `conductor.incident_acknowledged`).
- **Reserved slug.** `incidents` is now a reserved workflow slug. A workflow that already uses
  it can no longer be opened by `GET /conductors/incidents`; rename it.
- No new environment variable.

## Next release — canvas publishing is a grant (ADR 0413)

A system function brings no model-facing tools
([ADR-0413](adr/REDIRECTS.md#0413)): only capability plugins
can be granted to an agent, so a system function's tools reached no agent that could be granted them
(idaria#2510). The canvas publish tools (`canvas_publish_rows`, `canvas_publish_choice`,
`canvas_publish_lumen`) move from the canvas helper into the capability plugin
`@idaria/canvas-publish` (`idaria-ui-support`).

- **Canvas operators.** Update `ui-orchestrator` to 0.7.0, install `@idaria/canvas-publish`,
  and grant it to every agent a canvas is bound to. The instance default agent holds the base
  modules only ([ADR-0366](adr/REDIRECTS.md#0366))
  and cannot fill canvas views; bind the canvas to a named agent. An agent offered no
  canvas-output tool answers a new canvas view as plain chat, and the canvas says which grant
  is missing; deterministic actions of other plugins and refreshes keep working. Grant rows
  for `@idaria/ui-orchestrator` from before #2054 stop giving the tools once the helper is on
  0.7.0. Older helper versions keep working on the new kernel as before.
- **Plugin authors.** A system function that calls `ctx.tools.register` still gets its tool
  registered, and the kernel log names it once: `system function '…' registered the
  model-facing tool '…'`. Move such a tool into a capability plugin that requires a service of
  the system function. To learn whether an agent's model is offered a tool right now (registered,
  active and granted), a system function reads `offeredToolNames()` of the envelope's agent.
- No migration, no new environment variable.

## Next release — `ctx.tools.invoke` runs a tool only inside a grant (ADR 0393)

plugin-api 1.118.0. A plugin's `ctx.tools.invoke` now runs a tool only when a grant covers
the call ([ADR-0393](adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md)).

- **Update the canvas helper first, then the kernel.** `ui-orchestrator` (the
  "UI Presentation Helper" from `idaria-ui-support`) needs the version built for plugin-api
  1.118.0, which names the agent a canvas turn belongs to. That version also runs on an older
  kernel, so the order is: (1) update the plugin, (2) update the kernel. With an older plugin
  version on the new kernel, canvas turns are still answered by the agent, but the canvas
  fast path, canvas refresh, row details and native deterministic actions stop; an action may
  end without a visible answer. The kernel log then carries one line per activation:
  `system function '…' ran '…' through ctx.tools.invoke without naming the agent it acts for`.
- **Plugin authors.** Invoking the plugin's own tools needs no change. Inside an agent's turn
  the call runs only for tools that agent itself may call, and only for a plugin that agent
  holds (or a system function). Outside a turn no kernel tool runs, and another plugin's tool needs that plugin under
  `depends_on` (directly or through the dependency chain). A system function that runs a tool for an agent names it:
  `ctx.tools.invoke(name, input, { agentId })` with the id from `AgentEnvelope.agentId`. The
  kernel's question cards, calendar, roster and graph tools never run through
  `ctx.tools.invoke`. A refused call rejects with an error named `ToolInvokePermissionError`.
- **Services.** `nativeToolRegistry` and `orchestratorRegistry` are no longer resolvable by a
  plugin that is not bundled, whatever its manifest declares
  (`ServiceNotDeclaredError`). Register tools with `ctx.tools.register`.
- No migration, no new environment variable.

## Next release — helper and MCP tool names are reserved (#2554)

- **Plugin authors.** `ctx.tools.register` and `ctx.tools.registerHandler` also refuse every name
  that starts with `ask_` (the kernel's helper tools) or `mcp__` (MCP tools), for bundled modules
  too; the activation fails with `ReservedKernelToolNameError`, and the Builder refuses such an
  id in a spec. Rename the tool; no plugin in the idaria repositories is affected.
- **Channel plugins (ADR 0406).** The kernel bounds the failure text a channel plugin returns
  (one line, 300 characters, withheld when it looks like a raw error or carries a URL), keeps
  only lower-snake-case codes and never quotes a provider that throws. Return a stable `code`
  and a fixed sentence; log the original. `@idaria/channel-sdk` 0.3.29 adds the optional
  `ConversationRoster.statusCode`.
- No migration, no new environment variable.

## Next release — kernel tool names are reserved (#2511)

- **Plugin authors.** `ctx.tools.register` and `ctx.tools.registerHandler` refuse a name the
  kernel registers itself (for example `memory`, `ask_user_choice`, `consult`, `execute`,
  `publish`, `manage_routine`, `book_meeting`), also before the first agent is built. The
  plugin's activation fails with an error named `ReservedKernelToolNameError`, and the Builder
  refuses such a tool id in a spec. Rename the tool; no plugin in the idaria repositories is
  affected. The bundled memory providers, which provide `memory` by design, are unchanged; a
  local-dev package (`PLUGIN_DEV_DIR`) that reuses their id is refused like an upload.
- No migration, no new environment variable.

## Next release — `agentToolInvoker@1` is gone (#2508)

- **Canvas helper.** The kernel no longer publishes `agentToolInvoker@1`, the service the
  canvas' deterministic actions fell back to. It checked a tool against the instance default
  agent, which holds the base modules only since ADR 0366, so no deterministic action ran
  through it; nothing that works today stops. `ui-orchestrator` 0.6.2 (the "UI Presentation
  Helper" from `idaria-ui-support`) no longer reads it. Older versions still declare it under
  `optional_requires`, activate as before and get nothing back: the name is reserved, no plugin
  may publish it. Update the plugin anyway.
- **Plugin authors.** Run a tool for an agent with `ctx.tools.invoke(name, input, { agentId })`
  (system functions, plugin-api 1.118.0). `ctx.services.get('agentToolInvoker')` answers
  `undefined`, and `ctx.services.provide('agentToolInvoker', …)` throws.
- No migration, no new environment variable.

## Next release — stdio MCP config keys are checked (ADR 0402)

- The config fields of a stdio MCP server are environment variables of its process. Saving
  them (`PUT /api/v1/operator/mcp-servers/:id/config`) now refuses a key that is not a variable
  name (`[A-Za-z_][A-Za-z0-9_]*`) or a `{placeholder}` of the command line, a duplicate key, and a
  reserved runtime, loader or shell variable (`MCP_STDIO_RESERVED_ENV_KEYS` and
  `MCP_STDIO_RESERVED_ENV_PREFIXES` in `@idaria/orchestrator`): **400
  `invalid_mcp_config_schema`** with `code` and `key`.
- A stdio server that already carries such a key no longer starts: Discover and tool calls fail
  with `stdio config field "<key>" cannot be set as an environment variable`. Open the server in
  the operator UI, remove the field from its environment variables and save. Before the update:
  `SELECT name, config_schema FROM mcp_servers WHERE transport = 'stdio'` lists the keys.
- Removing a stdio field, or clearing its secret flag, now deletes its Vault secret.

## Next release — stdio MCP command lines take config values per argument (#2529–#2532)

- A `{placeholder}` in a stdio command line is now filled into its own argument after the line
  is split. A value with spaces or quotes stays one argument. A value can no longer stand for
  several arguments: a command `server {args}` with `args = "--a --b"` now passes one argument
  `--a --b`. Write each flag into the command line with its own placeholder instead. An
  argument that only an empty optional value made empty is left out, as before.
- When the config environment of a stdio server cannot be read (for example the Vault is not
  reachable), no new process is started: Discover answers `502` with
  `code: "config_env_unavailable"`, a tool call fails. A process that is already running is
  still used.
- Importing a stdio server from a registry checks its environment variables like a manual save:
  a reserved or malformed name is refused with **422 `invalid_mcp_config_schema`** (`code`,
  `key`) and nothing is stored. Discover answers the same for an earlier import whose registry
  entry declares such a name.
- The MCP server list carries `refusedEnvKeys` for every stored stdio key the check refuses.
- No migration, no new environment variable.

## Next release — plugin UIs: no inline styles, no own page title (ADR 0367)

- The plugin UI bundle (`/p/<id>/ui/…`) is served with `style-src 'self'`; `'unsafe-inline'`
  is gone. A `style` attribute or `<style>` element in a plugin UI no longer applies. Styles
  set through the CSSOM (`element.style.x = …`, React's `style` prop) still work.
- Package ingest refuses a `ui/` bundle with a `style` attribute, a `<style>` element or an
  `<h1>` in its HTML, or `setAttribute('style', …)` in its scripts: **422
  `package.ui_markup`** with `params.offenders` (file, line, token). An installed plugin
  keeps running; its next upload needs the fix.
- The operator UI themes plugin UIs from its own design tokens and sets `data-theme`,
  `data-palette` and `lang` on the plugin document itself. See
  `specs/470-dev-platform-plugin/plugin-ui-vocabulary.md`, "Host theme".

## Upgrading past v0.245.1 — the operator UI is built from its own repository

The operator UI now lives in
[`byte5ai/idaria-admin`](https://github.com/byte5ai/idaria-admin) (ADR 0364).
Each core release builds it from the commit `admin-ui.json` pins and publishes
it under the same image, `ghcr.io/byte5ai/idaria-web-ui`, with the same version
tag as the middleware.

- **Running published images (Compose, Fly, Render, the updater):** nothing to
  do. The service is still `web-ui`, the image name is unchanged, and the
  updater replaces it as before. The new UI keeps the runtime contract:
  `MIDDLEWARE_URL`, `WEB_UI_PUBLIC_SCHEME`, `UI_FRAME_ANCESTORS`, port 3000,
  `/health`.
- **Building from source** (`docker-compose.build.yaml`): the
  repository no longer contains `web-ui/`. Run `node scripts/admin-ui-checkout.mjs`
  from the repository root first; it checks out the pinned commit into `./web-ui`.
  The admin repository is public; the checkout needs no credentials.

## Upgrading past v0.210.0 — stdio MCP servers run as their own OS user

From this release the container image runs every stdio MCP server as the system user
`idaria-mcp` instead of the middleware's `node` user (#2306, ADR-0270). The image sets
`MCP_STDIO_RUN_AS=idaria-mcp`, installs `sudo` with a rule scoped to that user, and the
entrypoint sets `/data` to `0700` on every start. Remote (http) MCP servers are not affected.

- **Nothing to do for most installs.** The image brings the user, the rule and the variable.
  Fly (`fly/middleware.fly.toml`, volume `/data`), the Compose stack and the Azure VM stack
  (same GHCR image via Compose) pick it up with the image. The first start re-applies
  `chmod 0700 /data` to the existing volume; nothing is moved.
- **Compose:** stdio stays off by default (`MCP_STDIO_ENABLED=false`). With
  `MCP_STDIO_ENABLED=true` in `middleware/.env`, stdio servers now run isolated.
- **A stdio server that used `/data` or `/home/node`** (files, an npx cache, a config file) no
  longer finds them. Its home is `/home/idaria-mcp` (not persisted across image updates); pass
  what it needs through its config fields.
- **The env of a stdio server** is the SDK base, `LANG`/`LC_ALL`/`LC_CTYPE`/`TZ` and its own
  config values on every install. A server that relied on another variable of the middleware's
  environment (for example a proxy setting) needs it as a config field.
- **All stdio servers share the user `idaria-mcp`.** They are isolated from the middleware, not
  from each other: one stdio server can read another's config values. Each gets its own npm
  cache under `/home/idaria-mcp/.npm-cache/`.
- **If stdio is refused with `stdio_isolation_unavailable`** (Discover and the add-server form
  show it), fix the switch. Known causes: a runtime that forbids setuid
  (`--security-opt no-new-privileges`, some rootless or hardened runtimes), a custom image
  without `sudo`, the user or the sudoers rule from the repo `Dockerfile`, or a different runtime
  user than `node`. Only as a deliberate last resort set `MCP_STDIO_RUN_AS=` (empty): stdio
  servers then run as the middleware's user again and can read every stored secret (ADR-0211).
- **Fly:** the entrypoint sets the Machines API socket `/.fly/api` to `0600` when it exists. The
  middleware does not use it. This is still an open check: after the deploy, confirm that
  `ls -l /.fly/api` (if present) shows root-only and that the app is healthy.
- **`/home/node` is now `0700`.**

## Upgrading past v0.210.0 — agents' own bots on Telegram, Discord and Slack

Spec 2042 §5.3, §5.12 (S7), plugin-api 1.79.0, additive. Migration
`0105_agent_channel_identities` runs on boot.

1. **Operators:** an agent can get its own bot per channel under **Operator →
   Agents → the agent → Channels → Own bots**. It needs the channel plugin
   versions that declare `compat.core: ">=1.79.0 <2.0"` (Telegram, Discord,
   Slack). Without an own bot nothing changes: the shared bot with `/agent`
   and the name line.
2. **Behaviour change:** with those plugin versions every Telegram, Discord and
   Slack turn opens the routines scope, so agents there are offered the
   trigger tools and `manage_routine` (as in Teams and the web chat), and
   deliveries go out through the bot the conversation came through. The
   trigger limits and the kill switch apply unchanged (`TRIGGERS_ENABLED`).
   These turns do not become the person's Conductor reminder target
   (`conductorBinding: false`), so reminders and approvals still go where
   they went before.
3. **Purging a deleted agent** stops its own bots first; it answers `502
   channel_identity_release_failed` when an active plugin cannot stop one.

## Upgrading past v0.210.0 — the model gateway and the plugin sandbox enforce; `agent` and `extension` are retired

Spec 2042 §5.10 (#2053), plugin-api 1.83.0, contract step (S3b). It follows
the expand step below. **Breaking for operators** who relied on `observe`.

1. **Check before you deploy:**
   - on the live instance, still on the expand-step kernel,
     `GET /api/v1/admin/model-gateway` must be empty: no entry under
     `model_gateway.calls_outside_context` and none under
     `plugin_egress.observations`. Every entry there is a call the new kernel
     refuses. The remaining kernel call sites are fixed in this release; see
     `docs/model-gateway-call-sites.md`;
   - `MODEL_GATEWAY_MODE` and `PLUGIN_EGRESS_MODE` are no longer read. Both
     are always enforced. Remove them from your `.env` or Fly secrets; a
     value of `observe` has no effect any more;
   - raw model services (`anthropicClient`, `llm`, `llmProviderPool`) are
     refused to every plugin except `model` plugins and the kernel's own
     bundled system modules. Update plugins that still asked for one (for
     example older `channel-teams` versions that used `anthropicClient@1`)
     before you deploy;
   - a long-running task stored before this release has no execution
     context: its model calls are refused and the task fails with that
     reason.
2. **Installed plugins of kind `agent` or `extension`** (state of v0.210.0;
   the kind `extension` has since been removed, see "the plugin kind
   `extension` is gone" above) keep running as
   legacy ("Legacy" chip on the card, a notice on the plugin page). They can
   no longer be updated: an upload, install or update of a package of either
   kind answers `422 package.retired_kind` / `422 install.retired_kind`, also
   when the package is already installed under that kind. Install the
   migrated version instead: a capability (`tool`, `integration`) plus an
   agent built in the Agent Builder, or a `system-module` (named `system-function` since
   ADR 0459, see above) or `model`. The
   store lists registry and local packages of a retired kind as
   `incompatible`. A profile bundle or snapshot that brings such a package
   at another version, or onto a fresh instance, fails to import it with
   `package.retired_kind`.
3. **An update that makes a plugin a system module** needs the same explicit
   confirmation as a fresh install (`becomes_system_module`, the
   `confirm_archetype` flag). `extension` → `system-module` needs none. The
   prerequisites wizard asks for it and pauses until the operator answers.
4. **Plugin authors:**
   - declare one of the current kinds (`integration`, `tool`, `skill`,
     `channel`, `model`, `archetype`, `system-module`, `agent-template`);
   - declare `capabilities[].side_effects` for every tool. A tool that
     declares nothing is now checked like a `write` by discretion, against
     every label of the turn (`UNKNOWN_TOOL_EFFECT_POLICY` is gone);
   - reach models only through `ctx.llm`, and the network only through
     `ctx.http` or a request covered by the network permission;
   - a native tool can declare the PII fields of its result with the new
     `piiFields` option of `ctx.tools.register` / `registerHandler`. The
     Privacy Shield masks every declared column, whatever its classifier
     says. Kernels before 1.83.0 do not read it;
   - system modules can resolve one agent's envelope through the new
     `agentEnvelope@1` service;
   - a plugin that relies on `piiFields` or `agentEnvelope@1` declares
     `compat.core: ">=1.83.0 <2.0"`.
   See `docs/creating-plugins.md`.

## Upgrading past v0.210.0 — plugin kinds, the model gateway and the plugin network sandbox

Spec 2042 §5.10 (#2053), plugin-api 1.78.0, expand step: everything new is
accepted, the old paths keep working and are observed. The contract step
above (plugin-api 1.83.0) ends `observe` and the retired kinds.

1. **Plugin authors:** the manifest `kind` says what a plugin delivers
   (`integration`, `tool`, `skill`, `channel`, `model`, `archetype`,
   `system-module`, `agent-template`). A new package of kind `agent`, or one
   with a persona, speaker, `prompt_partial` skill or `AGENT.md`, is refused at
   upload (`422 package.retired_kind`, `package.persona_declared`); a package
   already installed keeps running until its migrated version replaces it.
   Personas ship as `agent_templates:`. Declare every tool's
   `capabilities[].side_effects`. Packages that use any of this declare
   `compat.core: ">=1.78.0 <2.0"`. See `docs/creating-plugins.md`.
2. **Operators, new settings (all optional):** `MODEL_GATEWAY_MODE` and
   `PLUGIN_EGRESS_MODE` (`observe`, the default, logs model calls outside an
   execution context and plugins' own network requests outside their
   permission; `enforce` refuses them), `OPERATOR_TOOLS_DAILY_MODEL_CALLS`,
   `MAINTENANCE_DAILY_MODEL_CALLS`, `IDARIA_CLI_PROFILE`. What observe saw:
   `GET /api/v1/admin/model-gateway`. Migration `0089_model_work_runs` runs on
   boot. Since the contract step the two modes are no longer read and both
   always enforce.
3. **Check before you deploy:**
   - an instance or agent kill switch that is still set now halts every model
     call of the instance or agent (chat, verifier, embeddings), not only
     execution scopes: clear stale ones (`execution_kill_switches`);
   - every Claude CLI spawn runs in one profile directory (`CLAUDE_CONFIG_DIR`,
     in the image `/data/claude-cli`); a `CLAUDE.md` or `.claude/CLAUDE.md`
     there refuses every spawn. Locally, set `IDARIA_CLI_PROFILE=inherit` if
     your shell's `CLAUDE_CONFIG_DIR` points at a personal configuration;
   - the CLI's tool list must match the offered loopback tools exactly, or the
     turn is refused.
4. **Dev platform 0.4.0** holds no provider key any more: it needs the
   instance's Anthropic model provider configured.

## Upgrading past v0.210.0 — Direct Line (`#agent` addressing) is gone

Spec 2042 (§5.2, #2052) replaces Direct Line with direct addressing of an
agent. For operators, channel authors and anybody who reads the chat stream.

1. **Users:** `#strategist <question>` is no longer routed to a specialist and
   sticky mode (`#strategist`, `#end`, `#orchestrator`) no longer exists. The
   text goes to the agent the user is talking to, unchanged.
2. **Operators:** `ORCHESTRATOR_DIRECT_LINE_STICKY` and the orchestrator setup
   field `orchestrator_direct_line_sticky` are gone. A value that is still set
   is ignored; remove it at your convenience.
3. **Channel and client code (`@idaria/channel-sdk`):** `SemanticAnswer`,
   `ChatTurnResult` and the stream `done` event no longer carry
   `delegatedAnswer` or `directLineSession`, and the types `DelegatedAnswer`
   and `DirectLineSessionState` are no longer exported. What a colleague
   contributed now arrives in `SemanticAnswer.contributions[]` (types in
   `@idaria/plugin-api`, `speaker.ts`). `agentsConsulted` stays.
4. Stored web chats: a `directLineSession` on an old message is dropped the
   next time the session is saved. Nothing to migrate.

## Upgrading past v0.210.0 — facilitator plugins: the first majors of three services are gone

For an instance with the facilitation engine installed, and for anybody
who wrote a plugin against `agentTurn`, `conversationMessages` or
`conversationSend`.

1. **Update the facilitation engine first, to 1.5.3 or later.** Older
   versions still ask for `conversationMessages` without a version. From
   1.4.0 on that is optional and harmless; before 1.4.0 the engine used the
   first majors for everything and does not work against this kernel.
2. **Your own plugin:** ask for `agentTurn@2`, `conversationMessages@2` and
   `conversationSend@2` by those names, and list them in the manifest
   (`agentTurn@^2`, …). The name without a version answers nothing now. A
   first major under `requires` keeps the plugin from starting; under
   `optional_requires` it is simply absent.
3. Nothing to do in the database: subscriptions of the first major are ended
   at boot (migration 0080).

A plugin of the old engine form (only `provides: facilitationEngine@1`, no
manifest kind `archetype`) is no longer the facilitation engine either; the
engine is the installed archetype plugin that delivers `facilitator`.

## Upgrading past v0.210.0 — `kind` of an agent is gone; say `archetype`

For anything that calls the operator API for agents. The web-ui needs
nothing.

- Read `archetype` where you read `kind` in the answers of
  `GET /api/v1/operator/agents`, `GET /api/v1/operator/agents/enabled`,
  `GET /api/v1/operator/channels` and `POST /api/v1/operator/agents`. The
  values are the same for the two archetypes `kind` knew (`standard`,
  `facilitator`).
- Send `archetype` where you sent `kind` to `POST /api/v1/operator/agents`.
  A body that still carries `kind` is refused with 409.
- The database column `agents.kind` is dropped at boot (migration 0079).
  Nothing has to be done by hand. Rolling the image back afterwards works;
  the column stays gone.

## Upgrading past v0.210.0 — a facilitation engine never gets the shared database pool

Applies to instances with a plugin of kind `archetype` installed (the
facilitation engine `idaria-agent-facilitator`). Instances without one need
nothing.

1. **Update the plugin before the kernel.** A plugin of kind `archetype` that
   still lists `graphPool` under `requires` (the facilitation engine before
   1.3.0) is refused the shared pool by this kernel and has no database. Install
   1.3.0 or later first; it keeps its tables in its own schema `plg_<plugin>`
   under its own database roles.
2. **Check that no role may create objects in `public`.** The kernel refuses a
   plugin database whose roles could create objects outside their schema. That
   right is the default on a database that was created before PostgreSQL 15
   (also after a later upgrade of the server). Check as any user:

   ```sql
   SELECT has_schema_privilege('public', 'public', 'CREATE');
   ```

   If it answers `true`, run as the database owner:

   ```sql
   REVOKE CREATE ON SCHEMA public FROM PUBLIC;
   ```

   The kernel's own user must keep its right to create there. It has it as
   the owner of the database; if your kernel connects as a user that is not
   the owner, grant the right by name **first**
   (`GRANT CREATE ON SCHEMA public TO <kernel user>`), and do the same for any
   other application that shares the database and relied on the default.
3. **If you skipped step 2**, the plugin shows "The plugin's own database could
   not be set up." in the store, and the technical detail names the statement to
   run. Run it and restart idaria: the kernel checks the plugin's database
   again on every start. Nothing is lost in between, the plugin simply does
   not run.

The plugin's roles keep the default `USAGE` on `public`. It cannot be taken
from one role only, and without a right on a table it reads nothing.

## Upgrading past v0.200.2 — the canvas (idaria UI) ships as plugins

The canvas packages are no longer part of the core image. They live in
[`byte5ai/idaria-ui-support`](https://github.com/byte5ai/idaria-ui-support) and
install like any other plugin, from the Hub or as a ZIP, under their old ids:

| Package | Version | Needed for |
|---|---|---|
| `@idaria/ui-channel` | 0.2.0 | the canvas WebSocket (`/idaria-ui/canvas`) canvas hosts connect to |
| `@idaria/ui-orchestrator` | 0.2.0 | `canvasChatAgent@1`, which answers every canvas turn |

The channel and the orchestrator work only together: install both.

**An instance that used the canvas** had these packages installed
automatically. Their registry entries, configuration and vault scopes stay,
but nothing activates them until the packages are uploaded again. To keep the
canvas working:

1. Before or right after pulling the new image, install `@idaria/ui-channel`
   and `@idaria/ui-orchestrator` (Store → Hub, or Store → Local with the ZIPs).
   The ids are free once the core no longer bundles them: on an older core the
   upload is refused as a bundled id.
2. Restart the middleware once. The boot copies the orchestrator's provider
   keys into the canvas plugin's vault scope, and it does so only for an
   installed plugin.

Until then a canvas client still pairs (`/.well-known/idaria-ui` is unchanged
and keeps advertising the canvas `wsUrl`), but the canvas connection fails: the
WebSocket upgrade is a 404.

**A new instance** has no canvas until both plugins are installed.

An old `@idaria/canvas-core` registry entry is a leftover: it is a library in
`idaria-ui-support` now, not a plugin. Uninstall the entry; the boot warning for
it gives no install hint on purpose.

## Upgrading past v0.181.1 — one error contract for plugin uploads, Hub installs and the builder

A plugin package reaches the host through three routes — ZIP upload, Hub
install and builder install — and all three feed the same ingest pipeline. They
now answer its refusals the same way (`middleware/src/plugins/ingestErrorContract.ts`):

| Refusal | Status | Codes |
|---|---|---|
| Host state says no | **409** | `package.id_conflict_builtin`, `package.id_conflict_bundled`, `package.duplicate_version`, `package.downgrade_blocked`, `package.incompatible_core` |
| Over a size cap | **413** | `package.too_large`, `zip.file_too_large`, `zip.total_too_large` |
| The package must change | **422** | everything else (`package.*`, `zip.*`) |

The body always carries `code` and `message`, plus `params` and `details` when
the pipeline sets them. What changes for an API client:

- **Hub install** (`POST /api/v1/install/registry/:id`): conflicts were partly
  422 and size refusals 422; they are now 409 and 413, and `params`/`details`
  are no longer dropped — also for a refused `depends_on` parent.
- **Builder install** (`POST /api/v1/builder/drafts/:id/install`):
  `package.incompatible_core` was 500 and is now 409 (`reason: conflict`);
  `zip.*` and other unmapped ingest codes were 500 and are now 422
  (`reason: manifest_invalid`); `params` is passed through.
- **ZIP upload** (`POST /api/v1/install/packages/upload`): codes it had not
  mapped (`package.entry_unscannable`, `package.ui_arbitrary_tailwind_value`,
  `package.migration_failed`, …) were 400 and are now 422. A file that is not a
  ZIP is **422 `zip.invalid`** whatever content-type or file name the client
  sends (it was 400 `upload.upload.multipart` for a non-zip mimetype); a
  multipart body that cannot be parsed is 400 `upload.multipart` (single
  prefix). An entry that escapes the package (`../x`, `/x`) is **422
  `zip.path_escape`** with `params.entry` (it was 500 `internal`).
- **Hub install of a package that is already there** (same version, same
  sha256 in the upload store) answers **200** with `"already_present": true`
  and the dependency chain, without downloading or ingesting again. It used to
  answer 422 `package.duplicate_version`.
- **Install-job configure** (`POST /api/v1/install/jobs/:id/configure`): a
  validation failure (`install.validation_failed`) leaves the job in
  **`awaiting_config`** with the field errors on `job.error`, so the corrected
  values can be sent to the same job. It used to move the job to `failed`, and
  every further configure answered 409 `install.wrong_state`. Other refusals
  (e.g. `install.template_invalid`) still end the job.

Nothing to do for the operator UI: it ships with the matching changes.

## Upgrading past v0.180.1 — installing an older plugin version is refused unless you confirm it

Installing a version **older** than the one a plugin already has used to go
through as if it were an update: the running instance was swapped, the config
migration ran, and the replaced package folder was deleted. Both routes that
can do it are now guarded.

- **Hub install with an explicit version**
  (`POST /api/v1/install/registry/:id?version=X`) and **ZIP upload**
  (`POST /api/v1/install/packages/upload`) answer **HTTP 409
  `package.downgrade_blocked`** when `X` sorts below the installed version.
  Nothing changes on the host: the installed version keeps its entry, its
  folder and its running instance.
- **To downgrade on purpose**, repeat the call with the consent flag:
  `?allow_downgrade=1` on the Hub route, or an `allow_downgrade=1` form field
  (or the same query parameter) on the upload route. The response then carries
  `"direction": "downgrade"`, and the log line reads
  `[upload] ingest OK … [downgrade]` with the migration as
  `v0.2.1 → v0.2.0 (downgrade)`.
- **The replaced package is kept until the new version activates.** It moves to
  `<uploaded-packages>/<plugin-id>/.retired-<version>/` and is deleted once
  activation succeeds — or right away when the plugin was not running, since
  there was no live instance for the swap to break. If activation fails, the
  folder stays and the log names its path: it holds the complete previous
  package, so the way back is to zip that folder and upload it with
  `allow_downgrade=1` (going back is itself a downgrade). At most one retired
  copy per plugin is kept, so a plugin's disk footprint can double during a
  swap.
- **Profile-bundle imports are unaffected**: a bundle pins exact versions, and
  the importer carries that consent itself (the swap is logged as
  `[bundle] vendored <id>: <old> → <new> (bundle pin)`).

No configuration change is needed. If you script plugin installs with an
explicit `?version=`, add `allow_downgrade=1` wherever you deliberately roll a
plugin back.

## Upgrading past v0.178.2 — tool refusals, SEO analyst, MCP outbound guard

- **Plugin tools can refuse a call readably (plugin-api 1.28.0).** A tool that
  throws `ToolRefusalError` (recognised by `name`) gets its message passed to
  the model as `Error: tool \`<name>\` refused the call: …` instead of the
  withheld notice; so do idaria's own `ctx.http` blocks. Throw it only when the
  tool did nothing and the message contains no data. Nothing changes for any
  other exception. A plugin that also targets older hosts can throw
  `Object.assign(new Error(msg), { name: 'ToolRefusalError' })`; an older host
  withholds it as before.
- **SEO analyst 0.2.0 fails instead of reporting on an unreached site.**
  `check_technical_seo` and `audit_site` now reject a blocked or unreachable
  root/start URL like `analyze_page` does, and a blocked robots.txt or sitemap
  shows up as the issue `fetch.blocked`. The plugin also activates without
  internet access now; only an audit mode or allow-list that forbids
  `target_base_url` still stops activation.
- **MCP: link-local and metadata hosts are refused.** A registry URL or a
  manual `http`/`sse` MCP server pointing at `169.254.0.0/16`, `fe80::/10` or a
  metadata alias is rejected on save, and a row saved earlier now reports
  `blocked_host` on Discover, rescan and tool calls instead of "fetch failed".
  Private and loopback hosts are unaffected. New optional switch
  `MCP_STDIO_ENABLED` (default `true`); set it to `false` to forbid stdio MCP
  servers, which start processes inside the middleware container. The host
  rule only works as an SSRF control with stdio off, since with stdio on the
  same admin can start any process anyway.

## Upgrading past v0.178.1 — answer verifier: Privacy Shield rendered answers are checked by their prose

Up to v0.178.1, `enforce` withheld every answer Privacy Shield v4 rendered
server-side (`answerSource: 'privacy-render'`, a `v4_render_answer` table or
list): the verifier may not see the real values the shield kept from the
model, so it never got the answer and recorded `unavailable` /
`privacy_shield`. Behind the shield, `enforce` therefore delivered almost no
data answer. This supersedes the "Privacy Shield v4 rendering and `enforce`
do not combine" point under v0.167.13 below.

- **The prose is verified, the values are system data.** The privacy guard
  (0.9.0, plugin-api 1.27.0) reports the model's prose apart from the rows
  (`PrivacyRenderedAnswer.prose`). The verifier checks that prose through the
  turn's privacy view, like any model answer; the cell values the server
  materialized from the turn's tool results never reach it. A contradicted
  prose buys the usual correction retry, which re-renders.
- **A render with no prose goes out as system data.** New skip reason
  `system_data`: released without the disclaimer, in both modes, with a
  `verifier_verdicts` row (`status = 'skipped'`, `reason = 'system_data'`).
  The web chat marks every rendered answer with an "original system data"
  chip instead of a verifier chip for such a turn.
- **Not checked, by design:** the model's choice of dataset and verbs (as with
  any tool query) and the column labels and rank header it writes into the
  table.
- **Still withheld in `enforce`:** a rendered tool error or sign-in prompt
  (`answerIsError`) and a render from a privacy guard older than 0.9.0 (it
  reports no `prose`, so prose and values cannot be told apart). (Behind the
  shield a Direct Line relay was withheld too; Direct Line was removed with
  spec 2042.) Upgrade the privacy guard together with the
  core.
- **`shadow` costs more.** Rendered answers with prose now run the full
  pipeline in `shadow` too: extra verifier model calls and rows that were not
  there before.

## Upgrading past v0.176.0 — auth cookies and pairing URLs take their scheme from the connection, not from a header

**This one can change behaviour on an existing deployment, so read it before
pulling the image.** Up to and including v0.176.0 the middleware decided the
`Secure` flag on `idaria_session`, `idaria_login_device` and the OIDC PKCE
cookie by reading the request's `X-Forwarded-Proto` header directly, and ran
with Express's `trust proxy` set to `true`. Whoever sent a request therefore
chose the flag: `Secure` on a plain-HTTP login that sent the header, and no
`Secure` behind a TLS proxy that did not set it
(`docs/security-architecture.md` §10o, issue #1310).

What changes:

- **`Secure` now follows the connection.** `req.secure`, which applies
  `X-Forwarded-Proto` only from a hop you have named.
- **`TRUSTED_PROXY_ADDRESSES` (new, default empty)** is Express's `trust proxy`
  value: the addresses, `IP/bits` blocks or `loopback` / `linklocal` /
  `uniquelocal` aliases of the proxies in front of the middleware. Empty means
  no hop may speak for the client. **It is not a hop count** — Express counts
  the immediate peer as a trusted hop, so `1` would trust a client that
  connects directly and believe the header it wrote for itself. A bare number
  is refused at boot, and neither is a `/0` block (`0.0.0.0/0`, `::/0`) — a
  zero-length prefix matches every address, which is the `trust proxy = true`
  this replaced.
- **`PUBLIC_SCHEME` (new, default `auto`)** — the scheme clients reach the
  deployment over: `auto` follows the connection, `https` declares TLS whatever
  the process can observe, `http` declares plain HTTP. One setting rather than a
  cookie flag, because it also decides the `https`/`wss` URLs the pairing
  descriptor hands out — a `ws://` URL on an HTTPS page is mixed-content
  blocked.
- **`WEB_UI_PUBLIC_SCHEME` (new, read by the web-ui, default `http`).** The
  `/bot-api` proxy now states `X-Forwarded-Proto` itself and drops the browser's
  value. It is a declaration, not a derivation: a Next Route Handler cannot
  observe its own TLS (`req.nextUrl.protocol` is built by next from that very
  header). Set `https` when the web-ui sits behind a TLS-terminating edge. The
  same value decides the scheme of the pairing descriptor the web-ui serves at
  `/.well-known/idaria-ui`.

**Does this affect you?** Check the Set-Cookie lines on a login:

```
curl -si -X POST 'https://<your-host>/api/v1/auth/login/local' \
  -H 'content-type: application/json' \
  -d '{"email":"<admin email>","password":"<password>"}' | grep -i set-cookie
```

Both cookies should carry `Secure` on any HTTPS deployment. If they do not,
pick one of the two settings below. The boot log prints what is in force:
`[middleware] request trust boundary: trusted proxies=…, public scheme=…`.

**Fly.io.** `fly/middleware.fly.toml` now sets `PUBLIC_SCHEME=https`, and
`fly/web-ui.fly.toml` sets `WEB_UI_PUBLIC_SCHEME=https`; a
`fly deploy --config fly/middleware.fly.toml` picks them up. `https` rather
than a proxy address because neither path proves TLS to `req.secure`: direct
requests come from Fly Proxy, whose address cannot be named stably, and
requests through web-ui arrive over `.internal`, a plain-HTTP 6PN hop with no
proxy in between. The one-click updater only swaps the image and keeps the old
settings — there, set both once with
`fly secrets set PUBLIC_SCHEME=https --app <middleware-app>` and
`fly secrets set WEB_UI_PUBLIC_SCHEME=https --app <web-ui-app>`. Without the
second, the web-ui's pairing descriptor keeps advertising `ws://`, which the
HTTPS page then blocks as mixed content.

**Render.** `render.yaml` now sets `PUBLIC_SCHEME=https` on the middleware and
`WEB_UI_PUBLIC_SCHEME=https` on the web-ui. An existing
blueprint deployment does not pick up a changed `render.yaml` on its own: set
both in the Render dashboard, or re-sync the blueprint.

**docker-compose.** Nothing to do for the shipped stack: both services are
published on `127.0.0.1` over plain HTTP, and the defaults correctly leave the
cookies without `Secure` — a browser would discard a `Secure` cookie served
over `http://127.0.0.1`, which looks like a login that silently does nothing.
If you put a TLS-terminating reverse proxy in front, set
`TRUSTED_PROXY_ADDRESSES` to its address **if** it sets `X-Forwarded-Proto`
and has a fixed address inside the compose network, and `PUBLIC_SCHEME=https`
if it does not. A proxy on the Docker host is the second case: `loopback` does
not match it (its requests reach the container from a Docker bridge address),
and the compose network's block would trust every client on the host (#3007).
Setting `https` on a stack that is still reachable over plain HTTP breaks
sign-in silently, so check the curl above afterwards.

**If you had worked around the old behaviour** by injecting
`X-Forwarded-Proto: https` at a proxy to get `Secure` cookies, that no longer
works unless you also name that proxy in `TRUSTED_PROXY_ADDRESSES`.
`PUBLIC_SCHEME=https` is the simpler replacement.

**Pairing URLs changed the same way, on all three surfaces.** The kernel's
`/.well-known/idaria-ui`, the channel's `/idaria-ui/info` and the web-ui's own
`/.well-known/idaria-ui` each derived `https` / `wss` from the same raw header,
so a client could pick the scheme of the canvas URL and login base it was then
handed. The two kernel surfaces now follow `PUBLIC_SCHEME` — which is why it is
one setting and not a cookie flag: set `https` for the cookies and the pairing
URLs stay `https`/`wss` with it. The web-ui surface follows
`WEB_UI_PUBLIC_SCHEME`, since that process has its own declaration. **Set both
on an HTTPS deployment**: the web-ui's descriptor is the browser-facing one, and
with only `PUBLIC_SCHEME` set it would still advertise `ws://`, which an HTTPS
page blocks as mixed content. `X-Forwarded-Host` is still honoured, and
`IDARIA_UI_PUBLIC_WS_URL` still overrides the whole URL — set it if a split
deployment advertises the wrong scheme after the upgrade.

## Upgrading past v0.171.5 — answer verifier: `enforce` releases an unconfirmed answer with a disclaimer

Applies only with `VERIFIER_MODE=enforce`; `shadow` is unchanged.

- **Unconfirmed is no longer withheld.** An answer whose claims the verifier
  could not all confirm, none of them refuted, now reaches the user with a
  short paragraph in the disclosure locale: "Hinweis: Ein Teil der Angaben in
  dieser Antwort ließ sich nicht automatisch bestätigen. Prüfe wichtige
  Angaben bei Bedarf im Quellsystem." ("Die Angaben … ließen sich nicht
  automatisch bestätigen …" when it confirmed none; English: "Note: some
  statements / the statements in this answer could not be confirmed
  automatically. …"). That covers the verdict `approved_with_disclaimer` and
  `skipped` with `no_checkable_claims` or `incomplete_coverage`: a partly
  confirmed answer, one whose claims no checker takes, one longer than the
  extractor reads, and one with a contradiction the evidence judge reported
  but could not confirm (judged on Privacy Shield placeholders, not
  reproduced on recheck, or citing no evidence, evidence it was never shown
  or another record than the claim is about). The badge
  stays `partial` or `unverified`, never `verified`. Behind the Privacy
  Shield a contradiction the judge found on a request masking changed
  therefore no longer stops an answer; one found on an unchanged request is
  rechecked and still can, and so can the deterministic Odoo re-query, the
  citation checks and the trace checks.
- **Still withheld:** a contradiction, a missing or invented `[ref:…]`
  citation, live data claimed without the call that fetches it (`blocked`), a
  turn the verifier could not run on (`unavailable`, Privacy Shield
  included), and an answer whose every check that ran failed technically
  (`check_failed`, for example when all of its claims went to the evidence
  judge during an outage). There is no setting to
  restore the stricter rule.
- **Fewer false gaps.** Extraction, the verbatim guard and the trigger now
  read the answer without its `[ref:…]` citation markers, as the user reads
  it; a marker mid-sentence used to make a faithful claim count as "not in
  the answer". The record a marker cites (`odoo:res.partner:42`) is still
  handed to the evidence lookup, for the claims of the marker's own sentence.
- The log line `[verifier/service] answer released with disclaimer run=…`
  (verdict, cause and per-claim bases; no answer text) marks each such
  answer.

## Upgrading past v0.167.17 — plugins: upload and install check `compat.core`

A plugin links against the host's `@idaria/plugin-api` at runtime. Its
manifest states the versions it runs on in `compat.core`, which until now was
only displayed. From this release on, a plugin whose `compat.core` excludes
this host's `@idaria/plugin-api` version is refused:

- **Upload, Hub install, builder install:** the ZIP is rejected before it is
  stored, with code `package.incompatible_core` (HTTP 409 on all three routes
  since the error-contract unification above; before it, only the upload
  answered 409).
- **Install from the store:** `install.incompatible_core` (HTTP 409). This also
  catches a package uploaded before this release.

The message names the plugin, its range and this host's version: install a
plugin version whose range includes it, or update idaria. Plugins that are
already installed keep booting, and the bundled plugins always match.

**Minimum host for Hub plugins.** A plugin's `compat.core` is the minimum host
it needs. `@idaria/plugin-web-search`, `@idaria/diagrams` and
`@idaria/plugin-discussion` 0.2.0 needed `@idaria/plugin-api` 1.20.0 although
their manifests admitted every 1.x host, and did not load on an older one.
0.2.1 loads there again; on such a host a failed call answers
`Error: <tool> failed; details are in the server log (ref <ref>)`, with the
full error in the log under that ref. `@idaria/plugin-discussion` 0.2.1
declares its real minimum, `compat.core: ">=1.3 <2.0"`.

## Upgrading past v0.167.13 — answer verifier: honest verdicts, `enforce` withholds what it could not confirm, re-entries replay tool results

One additive schema change, applied at startup: knowledge-graph migration
`0034_verifier_verdict_reason` adds a nullable `reason` column to
`verifier_verdicts`. One new, optional setting
(`verifier_resample_on_borderline`). Everything here applies only when the
answer verifier is enabled (`VERIFIER_ENABLED=true`, or the
`verifier_enabled` setup field of `@idaria/verifier`); withholding, the
stream retry and the tool replay only in `enforce` mode (`VERIFIER_MODE`, or
`verifier_mode`). The last section is the exception: it applies to every
turn behind the Privacy Shield. [`security-architecture.md`](security-architecture.md)
§6e and §7c have the full policy.

### Verdicts say what was checked (all modes)

- **SQL on `verifier_verdicts`.** `status` now also holds `skipped` (nothing
  checkable in the answer) and `unavailable` (the verifier could not run).
  Both used to be stored as `approved`, so the share of `approved` rows drops.
  It drops further because an answer the verifier could check only in part
  (a claim no checker accepts, more claims than `VERIFIER_MAX_CLAIMS`, an
  answer longer than the 6000 characters the claim extractor reads, or a
  claim the extraction returned that is not in the answer or longer than 300
  characters) is now `approved_with_disclaimer`, its unchecked claims and
  coverage entries counted in `unverified_count`, which now always counts
  every unverified claim of the row. A dashboard or query that reads
  `status = 'approved'` as "clean turn" is now correct, but its numbers
  change. The new `reason` column holds the closed reason code of a
  `skipped` row (`no_trigger`, `no_claims`, `no_checkable_claims`,
  `incomplete_coverage`) and of an `unavailable` row (`extractor_error`,
  `pipeline_error`, `privacy_shield`); it is NULL on every other row and on
  rows written before the upgrade.
- **Fewer confirmed claims from the evidence judge.** A judge verdict counts
  only when it cites an evidence snippet its own request showed, and a claim
  about one specific record is checked against exactly that record: a record
  missing from the knowledge graph leaves the claim unconfirmed, where a
  sibling record of the same model used to verify or contradict it. Behind
  the Privacy Shield, a claim the verifier cannot map back onto the answer
  the user saw is reported as not checked. Shadow-mode figures recorded
  before this update are not comparable with later ones.
- **Clients of the `verifier` stream event** (`/api/chat/stream`, public API
  keys). `summary.status` can be `skipped` / `unavailable`, `summary.badge`
  `unverified` / `unavailable`, and a `summary.reason` code,
  `summary.uncheckedCount` and `summary.uncoveredCount` appear. The badge is
  `unverified` or `unavailable` whenever no claim was confirmed or
  contradicted — also on an `approved_with_disclaimer` status — so key on the
  badge, not on the status. Show a result as checked only for `verified` /
  `partial` / `corrected` / `failed` with `claimCount > 0`; `corrected`, like
  `verified`, now means every claim was confirmed.
- **`VERIFIER_MAX_CLAIMS`** keeps its value and default (20) and caps how many
  claims are checked per answer. Claims beyond it are no longer dropped; they
  are reported as not checked. The claim extractor asks the model for one
  claim more than the cap and reports a list that reaches that limit as
  possibly incomplete, so a model that stops at the limit cannot hide claims
  either. Both keep the answer at "partly verified".
- **Plugins built against `@idaria/verifier` types.** A `switch` over
  `VerifierVerdict['status']` must handle the two new statuses before it
  compiles again. An `unverified` claim verdict may carry
  `cause: 'not_checked' | 'check_failed'`, and a claim may have the synthetic
  type `coverage_gap`. `ClaimExtractor.extract` now resolves
  `{ claims, gaps }` instead of a claim list, returns every valid claim
  instead of cutting the list at `maxClaims`, reads every `record_claims`
  call of the model's response, and names in `gaps` what it did not cover —
  claims that are not in the answer (`claims_not_in_answer`), which it used
  to drop without a trace; claims longer than `MAX_CLAIM_CHARS` (300;
  `claims_too_long`), which it used to cut to their first 300 characters
  before checking them; and, behind a Privacy Shield, claims that do not map
  back onto the answer the user saw (`claims_not_restored`). A claim's
  `text` is the span of the answer it quotes (case and whitespace may differ
  from the model's text), never longer than `MAX_CLAIM_CHARS`. A `switch`
  over `ExtractionGap` must handle both new values. Give `VerifierPipeline`
  the same `maxClaims` to cap the checks. A plugin that provides its own
  `verifier@1` pipeline gets its verdict held to its claims
  (`bindVerdictToClaims`): a status its claims do not back is lowered, and
  `approved` over no claim, an unknown status or a `reason` outside the
  closed codes is reported as `unavailable` / `pipeline_error`.
- **Knowledge-graph providers.** `findEntities` takes an exact-id filter,
  `FindEntitiesOptions.id` (`@idaria/plugin-api` 1.21.0, additive); both
  bundled backends implement it. A third-party `knowledgeGraph` provider that
  ignores the option returns other records, which the verifier now discards:
  claims about a specific record then get no graph evidence until the
  provider implements the filter.

Teams and Telegram need nothing: they keep receiving only the four badges they
know and show no badge for turns without evidence.

### `enforce` withholds what it could not confirm, on the stream too

> Superseded in part after v0.171.5: an answer the verifier could not fully
> confirm, none of it refuted, goes out with a disclaimer instead of being
> withheld (see "Upgrading past v0.171.5" above).

- **Answers the verifier could not confirm are withheld.** `enforce` delivers
  an answer only when its verdict is `approved`, or `skipped` because no
  trigger pattern matched the answer or the extraction found no claim in it.
  An answer released on either reason goes out unchecked. The trigger
  patterns cover euro amounts, accounting references, `yyyy-mm-dd` and
  `dd.mm.yyyy` dates, percentages, hour and day counts, and an aggregate
  keyword such as `Summe` or `total` in an answer that also holds a number of
  three or more digits, so an answer whose figures are all in other formats
  (a dollar amount, an English-format date) goes out unchecked unless it also
  holds such a keyword: `Total: $500` is checked.
  Every other verdict replaces the answer with a short notice in the
  operator's disclosure locale: a contradiction, but also a partly confirmed
  answer, an answer whose claims no checker takes, and a turn in which the
  verifier could not run. An answer longer than the 6000 characters the
  claim extractor reads is never fully covered, so once a trigger pattern
  matches it, the answer is always withheld. Before switching, run `shadow`
  and compare. Of the answers `shadow` verified, `enforce` delivers the rows
  with status `approved` and the `skipped` rows whose reason is `no_trigger`
  or `no_claims`. Count only rows written since this upgrade — an older
  `skipped` row has no reason:

  ```sql
  SELECT count(*) FILTER (
           WHERE status = 'approved'
              OR (status = 'skipped' AND reason IN ('no_trigger', 'no_claims'))
         ) AS delivered,
         count(*) AS verified
    FROM verifier_verdicts
   WHERE mode = 'shadow' AND created_at >= '<upgrade time>';
  ```

  Two things the rows do not show. Behind the Privacy Shield, `shadow` writes
  no row for an answer the verifier may not see — one the shield rendered
  server-side, or a turn that handed over no privacy view, such as a Direct
  Line relay — and `enforce` withholds every one of them; each such turn logs
  `[verifier/service] verification skipped run=<id>: <reason>`, so add their
  number to `verified`. And `shadow` runs no correction retry, so a
  contradicted answer `enforce` would correct counts as withheld here: the
  share is a lower bound in that respect.
- **Privacy Shield v4 rendering and `enforce` do not combine.** An answer the
  shield renders server-side holds real values the model never saw, so it is
  never sent to the verifier; `enforce` withholds it (summary `unavailable`,
  reason `privacy_shield`, a `verifier_verdicts` row with status
  `unavailable`). That includes rendered tool errors and sign-in prompts (and,
  until Direct Line was removed with spec 2042, a Direct Line relay behind the
  shield). With v4 rendering active, expect no rendered answer to
  reach users in `enforce`, except on a turn that also carries an input card:
  that exemption (next point) is checked first and releases the turn
  unchecked, rendered answer included. The shield's own refusal of a prompt
  it cannot mask and the security screening's quarantine notice go out as
  before, without a verdict.
- **Turns with an input card are delivered unchecked.** A turn that ends with
  a choice card, an MCP input form, a slot picker or an OAuth consent prompt
  is released without a verdict, and so is the answer the card rides on — a
  slot picker, a consent prompt or a choice card added after the answer can
  come with a complete factual answer.
- **Streaming clients wait for the verdict.** On `/api/chat/stream`, the
  public API-key stream and the canvas, no answer text arrives before the
  turn and its verification (two LLM calls plus the source checks) have
  finished; then the whole answer arrives at once, as a single text delta.
  The canvas skeleton waits too: it appears with a released answer and not
  at all with a withheld one. A turn without tool calls sends only its start
  events (routing, iteration start) in between on the API-key stream — give
  API clients a read timeout that covers a full turn plus verification.
- **The stream retries a contradiction.** Every stream consumer —
  `/api/chat/stream`, the public API-key stream, a channel that streams its
  turns — now gets one correction retry on a contradiction (canvas turns do
  not); `chat()` callers had it already. Nothing reaches the client before
  the final verdict; a client sees a second `iteration_start` while the
  retry runs, and a contradicted turn takes up to twice as long before its
  answer or the notice arrives. `VERIFIER_MAX_RETRIES=0` (or the
  `verifier_max_retries` field) switches the retry off on both paths.
- **Teams and Telegram** now show the notice instead of an answer that is
  still contradicted after the correction retry (previously delivered with a
  "contradiction found" badge); `VERIFIER_MAX_RETRIES` keeps its default
  of 1. An answer that ends with `NO_REPLY` after other text is checked like
  any answer; when the verifier withholds it, the channel posts the notice
  instead of staying silent.
- **API clients** that switch exhaustively over `done.answerSource` must
  handle `"verifier-blocked"` (always with `answerIsError: true`; `answer` is
  the notice). A client that renders `done.answer` needs no change.
  `done.verifier` now carries the verdict in `enforce` mode; the trailing
  `verifier` event is still sent, and its `summary.reason` can be
  `privacy_shield`. A withheld turn that had also failed after a tool
  committed keeps `degraded: true` and `committedTools`. Plugins compiled
  against `@idaria/channel-sdk`'s `AnswerSource` and `VerifierSummaryReason`
  types, or `@idaria/verifier`'s `VerifierUnavailableReason`, see the
  widened unions.
- **Not covered:** agents on the subscription-CLI runtime (`claude-cli`
  provider) and proactive routines are not verified, whatever the mode.

### Resample and retry re-generate the answer from the first run's tool results

- **The first run's tool results are replayed.** A borderline resample and a
  correction retry used to run the whole turn again, tools included, so a
  write could run two or three times for one message. They now get the first
  run's tool results back instead and execute none of the recorded external
  calls again. A sub-agent that interned data behind the Privacy Shield, or
  read a bypassed result, runs again, and its own calls are replayed the same
  way. When the re-sampled model wants a call the
  first run did not make, it runs only if it is one of the kernel's own
  reads; any other call — every plugin, MCP, specialist-agent and sub-agent
  tool — ends the re-entry: a resample keeps the first answer, a retry
  withholds it with the `failed` badge. Expect fewer `corrected` badges on
  turns that wrote something, and the log lines
  `[verifier/service] retry abandoned run=…` / `resample abandoned run=…`
  naming the tool or the reason. A re-entry that fails for any other reason
  logs `retry FAIL run=… class=<error class> code=reentry_turn_failed`,
  without the error's message.
- **Switching the resample off.** The new setup field
  `verifier_resample_on_borderline` of `@idaria/verifier` turns the
  borderline resample off with `false` (default `true`).
  `VERIFIER_RESAMPLE_ON_BORDERLINE` seeds it, like every `VERIFIER_*`
  variable, only when the plugin is installed for the first time; on an
  existing install set the field in the plugin's settings.
- **One record per message — the delivered answer.** A re-entry no longer
  writes its own session-log row, fact extraction, turn-hook events or
  `turn_receipts` row. When a message can be re-entered, its session-log row
  (with the knowledge-graph turn, fact extraction, an auto-promoted memory
  and `onAfterTurn`) is written once, right after the verdict, for the answer
  that goes out — a delivered retry's or resample's, not the first run's —
  or for the answer the final verdict withheld; the stream's `done.turnId`
  names that row, so "save as memory" saves the delivered answer. It still
  lands before the answer goes out. A message has one receipt row, written
  once after the last pass, whose receipt covers every pass and, behind the
  Privacy Shield, the verifier's requests on each; the delivered answer
  carries that receipt and the stream's `done.receiptId` names the row.
- **An upload is imported once per message.** A CSV or XLSX attached to a
  message that the verifier re-enters used to become a new dataset on every
  pass (two or three per file). The re-entry now reuses the first run's
  import and its dataset id. Datasets an earlier release created twice for
  one message stay; their owner can delete the extra copies through
  `DELETE /api/v1/datasets/:id`.
- **The correction hint names the claims only.** The hint no longer passes
  the value the verifier measured, or any other evidence it fetched, to the
  model: the retry corrects from the turn's own tool results or says that a
  claim could not be confirmed, so a retry that used to copy the verified
  figure may now be withheld instead. With `mask_user_prompt` on, the hint
  is masked like the user's message (its masked spans show on the message's
  privacy receipt), and a retry whose prompt cannot be masked is abandoned.
  Behind the Privacy Shield a retry whose hint the turn's masking would
  alter is not sent at all — the answer is withheld with the `failed` badge
  and the log says `retry withheld`.
- **Long-running tasks are unaffected by a re-entry.** A task started with a
  `<tool>_start` tool (for example a deferred sub-agent) keeps running its
  own tool calls while the verifier re-enters the message; it no longer ends
  as `failed` or abandons the retry because of it.
- **A failed write is not repeated.** Independent of the verifier, the
  orchestrator's own tool loops and a subscription-CLI sub-agent no longer
  repeat a write call (same tool, same input) that ended in an exception
  within the same message; the model gets a notice that the outcome is
  unknown. Sub-agents already behaved this way.
- **An MCP call is sent once per message the verifier may re-enter.** The
  MCP client used to re-send a call once after a transient transport
  failure, which cannot tell "never executed" from "executed, reply lost" —
  so a write could run twice below the replay. Inside a message the verifier
  may re-enter — in `enforce` with the correction retry allowed (on `chat()`
  also with only the resample), on the stream not on canvas turns — it now
  sends each call once: a lost reply reaches the model as the MCP error, and
  the model decides whether to ask again. Other turns keep the one retry.
- **What the replay does not cover.** It holds for one message in one
  process: a new message, a retried HTTP call or another instance runs its
  tools again. A tool result the Privacy Shield fails to intern no longer
  reaches the model raw, on a re-entry neither (next section).
- **API clients and plugins** reading run traces see `replayed: true` on
  `RunToolCall` / `RunAgentInvocation` entries a re-entry handed back
  (`@idaria/plugin-api` 1.21.0, additive).

### Behind the Privacy Shield, every turn: an uninternable result is withheld, a failed turn keeps its receipt

- **A tool result the shield cannot intern is withheld.** When interning a
  tool result throws (`internToolResultV4` in the privacy provider), the
  model used to get the raw result — for every tool but `query_dataset`.
  Every seam now hands it a short error notice instead, saying that the call
  ran and its result was withheld: the chat path, a sub-agent's inner calls,
  the subscription-CLI loopback dispatcher and the MCP input-card replay. A
  privacy provider that fails on every result now costs answers instead of
  sending rows to the model provider: expect turns that tell the user a
  result is temporarily unavailable, and the log line
  `privacy.internToolResultV4 threw — result WITHHELD`. The public MCP
  endpoint already refused such a call and is unchanged.
- **A turn that fails or that the client leaves keeps its receipt.** A turn
  that throws, or whose stream ends before `done` (an error, or a client that
  disconnects — also before the model ran, for example at the plan
  annotation after an MCP input-card answer was replayed), used to drop its
  privacy receipt while freeing its privacy state; one left at that first
  annotation was not freed at all. It now writes the receipt to
  `turn_receipts` like any turn — or, in a message the verifier may re-enter,
  merges it into the message's one row. That row belongs to the first run
  when the first run had a receipt, otherwise to the earliest re-check that
  had one, so a message whose only receipt comes from a re-check that failed,
  was abandoned or was cut off still gets its row. Expect receipt rows for
  failed and abandoned turns; a `done` event names one only when it is the
  message's row.

## Upgrading past v0.167.11 — answer check and tool errors behind the Privacy Shield, Excel formulas

Nothing to migrate: no schema change and no new variable. What an operator
notices ([`security-architecture.md`](security-architecture.md) §5a, §6c and
§6e have the full policy):

### The chat's completion waits for the answer verifier

Applies to instances that run both the privacy plugin and the answer verifier
(`VERIFIER_ENABLED`). The behaviour changes on update:

- **Streaming completion waits for the verifier.** The streamed text appears
  as before, but the final `done` event — the chat's "finished" state and the
  privacy receipt — arrives after the verifier's one to three model requests.
  Heartbeats keep the connection open meanwhile. API clients that read the
  receipt from `done` get it there as before, now including the verifier.
- **More receipts.** A verified turn now always has a receipt row, even when
  the verifier's requests were the only privacy-relevant event of the turn
  (new field `verifierEgress`, shown as "Answer check" in the web UI).
- **Fewer blocks and retries, never raw retries.** A contradiction the evidence
  judge found on placeholder values shows as a disclaimer instead of blocking;
  in enforce mode a correction retry is skipped (badge "failed") when its hint
  would have to carry masked values. Server-rendered table answers and Direct
  Line relays are no longer verified.

### Tool errors reach the model as withheld notices

- **Tool error text moved from the chat to the log.** When a tool throws, the
  model and the chat's tool card now see
  ``Error: tool `<name>` failed with <ErrorClass> (code <code>) [ref <ref>] …``
  instead of the driver or ORM message. The message, with its stack, is in the
  middleware log under the same ref (`grep 'ref=<ref>'`); on the chat path the
  ref is the turn's correlation id. A tool's *returned* `Error:` text still
  reaches the model, with personal data masked as `[masked:<type>]`, unless it
  looks like a record dump or a stack trace; then it is withheld and logged the
  same way. A failed `web_search` or `render_diagram` call shows the provider
  or diagram kind, the HTTP status and a ref; the upstream response and a
  connection error are in the log under that ref.
- **More receipt rows.** A turn whose only privacy-shield activity was a
  failing tool now writes a receipt (`/operator/receipts`), reaped by
  `RECEIPT_RETENTION_DAYS` as before.
- **A sub-agent does not repeat a call that ended in an exception.** The call
  may have taken effect before it failed, so a second identical call (same
  tool, same input) in the same sub-agent run gets
  ``Error: tool `<name>` was not called: …`` instead of running. A run trace
  shows that refusal where it used to show a second attempt.
- **Public MCP: a domain tool's sub-agent now works on masked data.** When an
  API key calls an `ask_<agent>` tool, that agent's sub-agent runs under the
  call's privacy gate: its model reads masked tool results and withheld error
  notices, as it does in chat, where before it read them in clear. Answers to
  API-key callers can differ from before. Nothing to configure.

For plugin authors: a tool that catches an exception should return
`toolErrorFromException(toolName, err)` (`@idaria/plugin-api` 1.20.0) instead
of `Error: ${err.message}`. Only text the plugin authors itself belongs in an
`Error:` result, and the dispatch seam redacts even that. A typed error class
of your own does not make its message authored text: keep a caught exception
on `cause` and an upstream response body on a separate field, and build the
`Error:` result from typed fields such as an HTTP status. The withheld notice
tells the model the call's outcome is unknown, and a sub-agent will not repeat
a call that ended with it; a tool whose failure is safe to retry (a read that
timed out) can return an `Error:` hint it writes itself instead. A tool that
returns an MCP connect prompt it wrote itself (text starting
`🔒 The MCP server "`) now has it interned like any other result: only the
prompt `McpManager` produced in the same dispatch reaches the model unchanged.
To surface one, call the MCP server through `ctx.mcp` and return its answer as
it is.

### The privacy guard pairs with this release

Tool-error redaction and the verifier's evidence projection need
`@idaria/plugin-privacy-guard` 0.6.0, which ships bundled with this release, so
a standard install has nothing to do. The plugin is not on the Hub, and a ZIP
with its id is refused unless `PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1` is set. An
older copy is therefore only active where someone put it in place of the
bundled one. With such a copy, or with another `privacy.redact@1` provider that
lacks the new methods, the kernel withholds every returned `Error:` text
entirely, every evidence-judge request fails closed (claims stay unverified),
and a second answer whose placeholders the model reworded is no longer held
back. The middleware log then shows `does not implement redactToolErrorText`
once per process. Upload a 0.6.0 or later build over that copy (with the same
`PLUGIN_ALLOW_BUNDLED_ID_OVERRIDE=1` that admitted it): a version-change
upload keeps the installed entry and carries its settings over. Removing the
copy instead takes four steps, and no privacy shield runs between the second
and the third — no redaction, no masking, no receipts:

1. Note `mask_user_prompt`, the deny-lists and the C1 detector URL.
2. Uninstall the plugin, then delete its package (deleting while it is
   installed is refused with 409 `package.still_installed`).
3. Install the bundled plugin from the Store, or restart the middleware.
4. Enter the settings from step 1 again; the bundled plugin starts with its
   defaults.

Plugins built against `@idaria/plugin-api` < 1.20 keep working: the new
service methods are optional.

### Excel exports: the application that opens the file computes the formulas

`create_xlsx` (`@idaria/plugin-office` 0.1.4, bundled with the middleware)
writes formula cells without a cached result and marks a workbook that holds a
formula for a full recalculation on open. Excel, LibreOffice or Google Sheets
compute every figure when they open the file; idaria evaluates no formula
itself, and a `result` the model sends with a formula is ignored.

- **Previews show formula cells empty.** Viewers that do not calculate (Quick
  Look, Teams and Outlook previews, Excel's Protected View) show them empty
  until the file is opened for editing. A generated workbook uploaded as a
  dataset without being saved in Excel first imports those cells as empty.
- **Formulas that reach outside the workbook are refused.** A formula may only
  call Excel's own worksheet functions by their English names and compute over
  cells of this workbook. A URL fetch (`WEBSERVICE`, `IMPORTXML`, …),
  `INDIRECT`, `HYPERLINK`, DDE, add-in functions, localised names such as
  `SUMMEWENNS`, or a reference to another file makes the call fail: no file is
  written, and the tool answers with an `Error:` naming the cell and the
  reason, so the model can correct the formula.
- An installation that runs a Hub copy of the plugin gets this once 0.1.4 is
  published to the Hub. That publish is a separate step and still open
  (handoff §13).

## Upgrading past v0.167.10 — password sign-in is rate-limited

**Nothing to do for most installs.** The defaults are safe on every shipped
topology. What changes for operators:

- **The defaults.** `AUTH_LOGIN_CLIENT_ADDRESS=socket`: the limiter keys a
  client by the TCP peer, which nobody can forge. Behind a reverse proxy that
  peer is the proxy, so every browser shares one address bucket; the limiter
  knows that and never brakes such a shared address as one client. When a
  proxy in front appends the client's address to `X-Forwarded-For`, set
  `xff:<n>`, n being the number of trusted hops counted from the right. On
  Fly.io the setting is `header:Fly-Client-IP`, not `xff:1` (see below).
  `AUTH_LOGIN_MAX_INFLIGHT=4` concurrent argon2 runs and 300 attempts a minute
  are the global capacity; beyond it the server answers 503 `auth.busy`.
- **Refusals instead of endless tries.** After five wrong passwords for one
  account from one client, further attempts wait (1 s, doubling, at most
  2 minutes) and answer 429 `auth.rate_limited`. A busy server answers 503
  `auth.busy`. Both carry `Retry-After`; scripted sign-ins
  (`curl … /api/v1/auth/login/local`) should honour it. Every spelling of an
  address counts as that one account: letter case, accents and the like
  open no second budget.
- **Known devices are not locked out.** A browser that has signed in to an
  account with its password is one of that account's known devices. Wrong
  guesses and floods from clients that have not signed in to the account use
  up neither its sign-in budget nor its reserved share of the capacity, so it
  still signs in with the correct password while they are refused.
- **Unlocking an account.** A successful sign-in, an admin's password reset or
  re-enabling the user clears the wait. When no admin session is available,
  restart the middleware: the limiter lives in memory and a restart clears it.
- **A new cookie.** A successful password sign-in (and the first-user
  wizard) sets `idaria_login_device`, once per sign-in, for the account that
  signed in. It makes that browser one of the account's known browsers: they
  share a sign-in budget of their own and a reserved share of the sign-in
  capacity. A session alone does not set it, so browsers that are signed in
  when the new version starts become known browsers at their next password
  sign-in. It authenticates nothing and survives logout. It is tied to the
  password its sign-in checked: after a password reset, a disable or a
  delete it no longer counts, not even when that sign-in was still being
  checked as the reset landed, and only a sign-in with the current password
  sets one that counts. Rotating the session signing key (the vault entry
  `core:auth/session_signing_key`) ends every such cookie and every session
  at once.
- **The first-user wizard shares the capacity.** Its password hash takes a
  slot of the same global capacity, so it can answer 503 `auth.busy` too;
  retrying after `Retry-After` is enough.
- **Passwords over 1024 characters can no longer sign in.** Setting one
  through the admin UI still works, so reset such a password to a shorter one.

**Fly.io.** Every client reaches the middleware from Fly's proxy or from
web-ui, so by default they all share one address. The limiter then relies on
the device cookie alone to keep operators apart. Key clients by the address
Fly's edge sets instead: `AUTH_LOGIN_CLIENT_ADDRESS=header:Fly-Client-IP`.
Not `xff:1`: Fly puts the app's own IP address right-most in
`X-Forwarded-For`, which would give every client the same key.
`fly/middleware.fly.toml` now sets it, so a `fly deploy --config
fly/middleware.fly.toml` picks it up. The one-click updater only swaps the
image and keeps the old settings; there, set the variable once with
`fly secrets set AUTH_LOGIN_CLIENT_ADDRESS=header:Fly-Client-IP --app
<middleware-app>`. This holds only while web-ui's `MIDDLEWARE_URL` points
at the middleware's `.internal` address, as `fly/deploy.sh` sets it. Through
a `.flycast` address, Fly's proxy would most likely set the header to
web-ui's own address, and every browser behind web-ui would share one client
key (`docs/security-architecture.md` §10m).

**Render.** The blueprint (`render.yaml`) keeps the default `socket`. web-ui
reaches the middleware through the middleware's public URL, so a request
through web-ui passes more proxies than one sent to the middleware directly,
and no single `xff:<n>` picks the browser's address on both paths. Under
`socket` every browser shares one key, which the limiter treats as shared;
known devices keep their own budget.

**docker-compose.** Keep the default `socket` unless every request reaches
web-ui through a reverse proxy that appends the client's address to
`X-Forwarded-For` (Caddy and Traefik do by default, nginx with
`proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`). Then
`xff:1` keys clients by their own address. To check it, send six wrong
sign-ins through the proxy with a made-up `X-Forwarded-For` value: the
`[auth] login refused` log line must name your real address. On its own, the
web-ui proxy forwards the browser's header unchanged, so it is not a trusted
hop.

`AUTH_LOGIN_IPV6_PREFIX` (default 64) sets how much of an IPv6 address counts
as one client, and `AUTH_LOGIN_MAX_INFLIGHT` (default 4) bounds concurrent
argon2 runs; see `middleware/.env.example`.

## Upgrading past v0.167.9 — sessions, canvas sockets, setup token, routine card buttons

Four hardening changes an operator may notice. Two can need action: an
install whose first-user wizard is still open (no admin exists yet) needs the
setup token the middleware prints to its log, and an install whose Teams
channel plugin is older than 0.26.1 needs that plugin updated before routine
card buttons work again.

### Signing out ends every session of that user

No action needed; this section is about behaviour you will notice.

- **Sign-out is server-side and account-wide.** Signing out ends every session
  of that user, on every device, not only the one in this browser. So do an
  admin password reset and disabling a user. A copied cookie stops working on
  the next request instead of at its expiry. Resetting your own password signs
  you out as well.
- **One new auth migration** (`0003_users_session_version.sql`) adds a
  `session_version` column to `users`. It is additive and runs at boot like
  every other migration, and existing sessions stay valid through the upgrade.
- **The new check needs Postgres, and an outage is not a sign-out.** Every
  authenticated request now reads the user's row. While that read fails, API
  calls answer 503 `auth.unavailable` and the UI keeps you signed in and
  retries; it does not bounce you to the login page.
- **Open canvas connections end with the session.** The canvas
  WebSocket is closed with code 4401 when the cookie that opened it expires
  (at most 4 hours after sign-in or the last renewal) and with 4403 when the
  session is revoked. A socket in use is re-checked before its next message
  once its last check is older than `WS_SESSION_FRAME_RECHECK_MS` (new,
  optional, default 5000 ms; 0 checks every message), an idle one every 60
  seconds. While the database cannot be read, canvas requests are refused
  with an error the user can retry, and the connection stays open. Clients
  built on `@idaria/canvas-core` 0.2.0 or later stop and ask to renew or sign
  in; older clients keep reconnecting into a 401 until the user signs in
  again. Renewing the session in the browser does not extend a socket that is
  already open: the client reconnects with the renewed cookie.
- Rotating the session signing key is still the lever for signing out *every*
  user at once.

### The first-user wizard asks for a setup token

**Nothing to do on an instance that already has an admin.** The change only
affects the first-user wizard (`/setup`), which such an instance has closed for
good.

**An instance whose wizard is still open** (fresh install, no user created
yet) now asks for a **setup token** before it creates the first admin. With
`ADMIN_SETUP_TOKEN` unset, the middleware generates one at start and prints it
once per start to its log. The value stays the same across restarts and
replicas until the first admin exists.

```bash
docker compose logs middleware | grep "setup token"      # compose
fly logs -a <middleware-app> | grep "setup token"         # Fly.io
```

Paste it into the wizard's **Setup token** field. To choose the value yourself,
set `ADMIN_SETUP_TOKEN` (at least 16 characters) in `middleware/.env` or as a
platform secret before the start. An empty `ADMIN_SETUP_TOKEN=` counts as unset.
The desktop app was exempt at the time; that exemption went with the desktop
app ([ADR 0481](adr/0481-idaria-ships-as-a-server-only.md)), so every install
asks for the token.

Two behaviour changes worth knowing:

- **Scripted setup** (`curl … /api/v1/auth/setup`) must send the token as the
  `setup_token` JSON field. Without it the answer is 403
  `auth.setup_token_invalid`. There is no header variant. The token is
  checked before the setup state, and the running process keeps its token:
  a generated one until the next restart after the first admin was created,
  a configured `ADMIN_SETUP_TOKEN` on every boot. In that time a request
  without the valid token gets 403 on an instance that is already set up,
  not 410, and `GET /api/v1/auth/providers` reports
  `setup_token_required: true` next to `setup_required: false`.
  `setup_required` only says whether the wizard is available: it is also
  `false` without a local sign-in provider and on a process whose wizard was
  disabled at boot, when no administrator exists. A script that wants to know
  whether setup is done sends a body with only `setup_token` (with an email
  and password an open wizard would create the first administrator) and
  reads the answer: 410 `auth.setup_locked` means users exist; 400
  `auth.setup_invalid_email` means the wizard is open and nothing was
  created; 410 `auth.setup_no_local_provider` (checked first, with or
  without users) and 410 `auth.setup_disabled` say neither.
- **Emptying the `users` table does not reopen the wizard on the running
  process any more.** A process that started with users answers 410
  `auth.setup_locked` while any exist, as before, and 410
  `auth.setup_disabled` once the table is empty, until the middleware
  restarts. With `ADMIN_SETUP_TOKEN` set, both 410 answers need the token in
  the request; without it the answer is 403, as above. It used to create an
  admin anyway. Restart, then open the wizard.

Parallel wizard submissions now create exactly one admin. A late one gets 410
`auth.setup_locked`, and one that collides with a slow database gets 409
`auth.setup_in_progress`, which is safe to retry.

### Routine card buttons need channel-teams 0.26.1 or later

The buttons on a routine card in Teams (Pausieren, Aktivieren, Löschen, Jetzt
auslösen) now act only for the user who clicked them, and the middleware refuses
a click whose channel plugin does not say who that was. The Teams channel plugin
(`@idaria/channel-teams`) sends that identity since **0.26.1**.

- With channel-teams 0.26.1 or later, nothing changes.
- With an older channel-teams, every routine card button answers *"Konnte die
  Routine nicht …: Keine Benutzeridentität für diese Karten-Aktion übermittelt …"*
  until the plugin is updated. Update it from the Hub before or right after the
  middleware. Routines keep firing on schedule in the meantime, and the Operator
  UI's Routines page can still pause, resume and delete them.
- Each refused click is logged at error level as `[security] REFUSED routine card
  action …`. If those lines keep appearing after the update, some channel plugin
  still sends clicks without the user's identity.

## Upgrading past v0.167.7 — self-update overlay, framing, web-ui user, sandbox limits

Four hardening changes an operator may notice. None needs action on a
default install. On an install that runs the self-update overlay
(`docker-compose.update.yaml`), the first one does, and Admin → Update cannot
apply it.

- **The self-update overlay needs one `up` by hand.** The overlay now puts
  `docker-socket-proxy` on its own internal network, `idaria-control`, and the
  updater's health gate no longer follows redirects. Admin → Update cannot
  apply either: the updater replaces the middleware and web-ui, never the
  compose files, the proxy or itself. Until compose re-applies the overlay,
  the proxy stays on `idaria`, where the middleware (plugins included), the
  web-ui and every sidecar can reach it, and whatever reaches it controls the
  host. Pull the new compose files, then run `up` with both files, plus
  every other overlay you use:

  ```bash
  docker compose -f docker-compose.yaml -f docker-compose.update.yaml up -d
  ```

  On a manual upgrade, this is step 4 of the general steps. If you upgrade
  through Admin → Update, run it by hand afterwards; it also restarts the
  middleware and web-ui once, on the images they already run. Then run the
  [control-network check](#checking-the-control-network): only `PASS` shows
  that the proxy is out of reach. Details:
  [Already running the overlay](#already-running-the-overlay).
- **Operator pages can no longer be framed.** Every operator page now sends
  `Content-Security-Policy: frame-ancestors 'none'` and
  `X-Frame-Options: DENY`. Plugin UIs and Teams tabs under `/p/*`, and
  everything under `/bot-api/*`, are unchanged. If you embed operator pages in
  another site (an intranet portal, a custom Teams tab pointing at `/chat`), set
  `UI_FRAME_ANCESTORS` on the **web-ui** service to the allowed origins, with
  the whole value in double quotes:

  ```bash
  UI_FRAME_ANCESTORS="'self' https://portal.example.com"
  ```

  It is read per request, so the published image picks it up on restart
  without a rebuild.
- **The web-ui container runs as `node` (uid 1000).** The shipped compose, Fly
  and Render setups mount nothing into it, so nothing changes there. If you
  mount a volume into the web-ui container yourself, make it writable for
  uid 1000. The self-updater recreates the container with the new image's
  user.
- **Sandbox containers have ceilings.** With `sandbox_execute_enabled` or
  `sandbox_publish_enabled` on, every container that runs agent code is capped
  at 512 MiB (swap included), 1 CPU and 256 processes. A heavier job, such as
  a large build, is now killed or throttled instead of competing with the
  middleware for the host. Raise the orchestrator setup fields
  `sandbox_memory_mb`, `sandbox_cpus` and `sandbox_pids_limit`, or set
  `IDARIA_SANDBOX_MEMORY_MB`, `IDARIA_SANDBOX_CPUS` and
  `IDARIA_SANDBOX_PIDS_LIMIT` on the middleware, within 6 to 1048576 MiB,
  0.01 to 1024 CPUs and 1 to 4194304 processes. There is no "unlimited": a
  value outside those ranges is ignored and the default applies, because
  Docker would run some of them (such as 0.000001 CPUs) with no limit at all.
  Existing persistent sandboxes get the limits the next time they are used;
  apps published before the upgrade keep running without them until you
  publish a new version. Since the in-force check (see the CHANGELOG), a
  sandbox container whose limits Docker cannot apply runs nothing: the
  request fails, and the container is stopped and kept with its files.
  Removing it (`docker rm -f <name>`, the name is in the error) gives the
  scope a new container with the limits.

## Upgrading to 0.115 or later — `CREDENTIAL_KEYCHAIN_KEY` is required

> **Do this before pulling the image, or the update rolls back.**

Since v0.115 the middleware resolves a second master key at boot,
`CREDENTIAL_KEYCHAIN_KEY`, for the credential keychain (#578 / #778). It
follows exactly the `VAULT_KEY` rules: base64 of 32 random bytes, a dev-file
fallback under `NODE_ENV=development`, and a **hard boot failure** under
`NODE_ENV=production` when unset — which is what the shipped image runs.

What that means for an instance installed before v0.115:

- The old version never needed the key, so nothing ever asked you for it.
- The new version throws `CREDENTIAL_KEYCHAIN_KEY is required when
  NODE_ENV=production` before it starts listening.
- A rolling update (compose or Fly executor) therefore ends in
  `health gate failed: never_reachable (observed version: none)` and is rolled
  back. The instance keeps running the old version; nothing is lost.

### Steps

1. Generate a key — a **different** value than `VAULT_KEY`, it protects a
   separate trust domain:

   ```bash
   openssl rand -base64 32
   ```

2. Set it where the middleware reads its secrets:
   - compose: `CREDENTIAL_KEYCHAIN_KEY=…` in the project-root `.env`
   - Fly: `fly secrets set CREDENTIAL_KEYCHAIN_KEY=… --app <middleware-app>`
   - Render: add the env var on the middleware service (new blueprints
     generate it automatically)
3. Keep it as safe as `VAULT_KEY`: losing it makes keychain entries
   unrecoverable.
4. Run the update again.

Fresh installs via `render.yaml` or `fly/deploy.sh` generate the key
themselves; only pre-v0.115 instances have to add it by hand.

## Upgrading to 0.3

> Stub. Fill this in as part of the 0.3 release.

### Breaking changes

- _none recorded yet_

### Steps

1. Pull the new image.
2. Run the database migration if the schema changed (called out in the
   CHANGELOG).
3. Update any plugins built against an older `@idaria/plugin-api`.

## Keeping this guide current

Add a section per minor version as part of the release process. Even a short
stub beats a blank page: record renamed env vars, schema migrations, and
removed config keys while they are fresh.
