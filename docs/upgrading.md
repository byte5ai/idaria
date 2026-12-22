# Upgrade and migration guide

How to move an idaria deployment from one version to the next.
The GitHub Release notes record *what* changed (see
[`CHANGELOG.md`](../CHANGELOG.md)); this guide covers *how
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

1. Read the section for your target version below, plus the GitHub Release
   notes since your current one.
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

Because only the image changes, settings that later `fly/*.fly.toml` files added
never reach an older machine. Set each one that is missing, on its own:
`fly secrets set PUBLIC_SCHEME=https --app <middleware-app>`,
`fly secrets set AUTH_LOGIN_CLIENT_ADDRESS=header:Fly-Client-IP --app <middleware-app>` (keep a policy you set
on purpose, e.g. behind another proxy) and `fly secrets set WEB_UI_PUBLIC_SCHEME=https --app <web-ui-app>`. Without the
schemes the canvas is advertised as `ws://`, which an HTTPS page blocks; without
the client address the login limiter has no per-client bucket. The client address
holds only while web-ui's `MIDDLEWARE_URL` is the middleware's `.internal` address. A secret outranks the same key in
`[env]`, so after a later `fly.toml` change to one of these, update or unset the secret too.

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

## Next release — a bypassed web search no longer labels its chat "personal" (plugin API 2.6.0)

With a plugin's privacy mode on "Bypass", every result that reached the model raw labelled the turn
`classification:personal`. The label stays with the chat, so one bypassed web search made later tool
calls of that chat fail with `classification_not_accepted`. A bypassed result still sets the label,
with two exceptions (ADR 0494):

- the tool declares that it returns public information only (`publicResults`, new in plugin API
  2.6.0). The bundled Web Search (0.2.4) declares it;
- the field-classification page holds fields of the tool and every one of them is confirmed or
  auto-approved, so the shield would pass the whole result unmasked anyway.

A tool of an MCP server and a tool that declares personal fields (`piiFields`) always set the label.
A refused tool call also writes a log line `[discretion] refused` with the tool, the target system
and the reason codes.

Nothing has to be done. To know before you update: a bypassed plugin of your own that returns only
public data keeps the label until its author sets `publicResults` or you have confirmed its fields.
A field you take back clears its tool for up to one more minute. Chats labelled before the update
keep their label; a new chat session starts without it.

## Next release — an answer the fact check withheld no longer enters the agent's memory

With the fact check in `enforce`, an answer it withheld never reached the person, but the stored turn kept the
draft: the Knowledge Graph turn with its embedding, and the facts extracted from it. A later turn could recall it
as something the agent had said. Such a turn is now stored like one the identity guard withheld: the person's
message stays, the answer text and the embedding are removed, and no facts are extracted.

Nothing has to be done. Turns stored before the update keep the draft and the facts learned from it; they are not
cleaned up. `shadow` mode is unchanged, because it withholds nothing.

## Next release — an agent without a display name uses its registry name everywhere

An agent whose profile has no display name answered under its registry name, but its system prompt
carried no name, so it said that none was configured. It now introduces itself under the registry
name, and the AI disclosure line and the "model unavailable" notice use that name too. A display name
in the profile still wins.

Nothing has to be done. To know before you update: `ai_disclosure_assistant_name` used to sign the
answers of every agent without a display name. It now names the assistant only where no registry agent
speaks; to keep that name on an agent's answers, set it as the agent's display name. The system prompt
of every agent without a display name gains one line, so its prompt cache starts fresh once.

## Next release — an agent set to "One model" runs on that model while per-turn routing is on

With "Per-turn model routing" on (System > LLM), an agent whose Model tab says "One model" with a main model
of its own was still routed: simple turns ran on the platform's simple model, complex ones on its complex
model. Such an agent is no longer routed: its turns run on its main model, or on the fallback of its model
policy while that model is unavailable. Its small internal checks (working mode, boundaries, identity) use the
main model too, as with a fixed primary model.

Nothing has to be done. Costs and answer quality of these agents can change with the update; to keep per-turn
routing for one of them, set its Model tab to triage or clear its main model.

## Next release — a team lead answers for members that have no bot of their own in the chat

A lead asking a member of its team in a messenger used to be refused wherever the member had no bot
of its own in that chat: on a channel with one bot for all agents, in a one-to-one chat, or when the
member's bot was not in the room. The person got an explanation instead of an answer. Now the member
is asked there too, with its own rights as before, and the lead passes the answer on in its own
message and says whose information it is. Nothing is posted in the member's name. A member with its
own bot in the chat keeps answering as itself, and outside a team nothing changes.

Nothing has to be done. To know before you update: in such a chat the person reads the lead's wording,
not the member's, and a value the member's Privacy Shield keeps from models is not shown there (the
lead says so); with a bot of its own for the member, or in the web chat, the member's message carries
it. A member that runs without a Privacy Shield cannot be passed on and is reported as not answering.

## Next release — uploads in the web chat and in Teams are screened like Telegram photos

The inbound security screener checked the name and type of a file only when the channel handed it over
inline, as Telegram does with photos. A file the channel stores first (the web chat, Teams) was never
shown to it, and such a turn counted as `allowed`. Now every upload is screened by name and type,
whichever way it arrives.

Nothing has to be done. To know before you update: under the default posture (`auto`) a turn with an
upload in these channels now makes one screening call to the agent's own model, or to your screening
proxy, with the file name masked like the turn's model call. In `enforce` mode a flagged upload is
answered with the screening notice instead of an answer, and an unreachable screener shows up as
`unscreenable` in `GET /api/admin/security/screening` and in the `[security-audit]` log. An agent with
upload ingest off sends no file name to the screener.

## Next release — a team stores the consultation settings it implies (migration 0164)

A lead may ask the members of its team because of the assignment alone. Nothing of that was stored, so
the consultation settings of both agents showed "off" for a team that worked. Adding a member now also
switches "may ask other agents" on for the lead and "may be asked" on for the member and writes a grant
lead → member with the default terms, marked as the team's (`agent_consultation_grants.via_team`).
Taking the member out of the team removes that grant again; a grant you set or edited yourself stays,
and so do the switches.

Migration 0164 adds the column and writes the same for every team that exists. It writes no audit rows;
changes from then on are audited as `agent.consultation_change`. Nothing has to be done. To know: with
the stored grant a lead may also ask its member in a turn nobody started (routine, trigger), by the
ordinary consultation rules and without any capability of the member. Nothing is stored for a team the
instance default agent leads. If
you do not want that for a pair, revoke the grant under the lead's consultation settings; the team
keeps working for people who ask the lead.

## Next release — "Reset chat" now also clears the agent's view of the chat

After "Reset chat" the agent used to get up to ten turns from before the reset back from the
knowledge graph. It now starts at the reset, like a fresh chat, in its context and in its own
`query_knowledge_graph` reads of that chat; memory and the graph keep the earlier turns, and a
plugin reading the graph through `knowledgeGraph@1` still gets them. Nothing has to be done.

Plugin API: `LoadSessionBriefingInput` gains the optional `historyStartsAt` (epoch ms). A plugin
that provides its own `sessionBriefing@1` must leave out every turn, summary and open task written
before it.

## Next release — the file tools are offered only where a stored file can be read (migration 0165)

`read_attachment` and `transcribe_recording` read a file by its storage key, and a key is readable only when the channel
stated the file as `storedAttachments` on the turn it came with. Until now both tools were offered on every turn of
every messaging channel, also on channels that never state a stored file (Telegram, Slack, Discord, WhatsApp, iMessage).
There the agent could not use them and still advised people to upload a file again or to send it as Word or PDF. They
are now offered only on a turn that states its own uploads, or in a chat that already holds a readable upload (so an
earlier file can be read again, in Teams and in the web chat).

Nothing has to be done. Migration 0165 adds one index for the lookup. If you maintain a channel plugin of your own
that stores uploads: it has to state them as `storedAttachments` (the `[attachments-info]` text block alone was never
read). A turn that only names a channel user no longer gets the tools.

## Next release — an agent reads its own memory in turns that carry another chat's context

`@idaria/memory-postgres` and `@idaria/memory` now declare `side_effects: none` for their `memory`
tool in the manifest. It used to declare nothing and was checked like a write to an outside system,
so a `view` in a turn that pulled in a related turn from another chat was refused with
`integration_undeclared`. Now a `view` reads the note, and no `discretion_flow_audit` row is written
for the memory plugin. Every other memory command is still checked against the readers of the target
tier, also when a plugin's own memory handler serves it. New: the `memory` tool of a helper an agent
delegates to, and the `memory` tool of a subscription-CLI turn, get the same check. Before, they wrote
without it; now such a write in a turn that carries another chat's context can be refused, with a
`memory` row in `discretion_flow_audit`.

Nothing has to be done. A readership declared for `@idaria/memory-postgres` or `@idaria/memory` only
to get memory reads through no longer decides anything for the `memory` tool and can be removed
(`DELETE /api/v1/admin/discretion/readerships/<plugin id>`, URL-encoded). Keep it if you declared the
plugin `restricted`: that sensitivity still marks what the memory tool reads.
A memory plugin of your own that registers `memory` is still checked like a write until its manifest
declares `side_effects: "none"` for the `memory` capability.

## Next release — no setup token is printed while `local` is not an active sign-in method

A fresh install without `local` in `AUTH_PROVIDERS` (or with `local` switched off) used to print a
setup token and log `/setup wizard unlocked`, although the wizard refused every request with
`410 auth.setup_no_local_provider`. The kernel now prints no token on such a boot, logs one line
saying the wizard stays closed and why, and `GET /api/v1/auth/providers` reports
`setup_token_required: false` (still `true` when `ADMIN_SETUP_TOKEN` is set).

Nothing has to be done. If `docker compose logs middleware | grep "setup token"` finds nothing on a
fresh install, add `local` to `AUTH_PROVIDERS` and restart. If `local` is listed there but was
switched off under the sign-in methods in the admin UI, sign in with another configured method and
switch it on. A wizard that was closed at boot stays closed until the next restart
(`410 auth.setup_disabled`), also when `local` is switched on in between.

## Next release — a messenger no longer hands the agent values the Privacy Shield hid

Under the Privacy Shield an agent's model gets a tool result with its free-text fields masked, and the server writes
the real values into the answer. Telegram and Teams keep the chat's history themselves and handed that delivered
answer back with the next message, so on a follow-up question the model read titles, excerpts, amounts and dates of
the table it had not seen before, and could repeat them. Now the kernel hands the model such an answer as the model
may see it, with `[masked]` in the hidden cells. A follow-up question about a value in the table is answered as in the
web chat: the agent says it cannot see the value, or fetches it again. No channel plugin has to be updated
([PRV-69](areas/privacy-runtime.md#prv-69), ADR 0492).

Nothing has to be done. To know before you update: answers an agent gave on such a follow-up question before the
update are stored turns like any other and can still come back through recall, in any channel. If that matters for a
chat, delete the chat or the memories made from it.

## Next release — `POST /chat/steer` answers once the steer is applied

`POST /api/chat/steer` used to answer 202 as soon as it buffered the message, and a turn that then ended with a
card, an error or an abort dropped it without a word. The route now waits until the turn folded the message into
its conversation (202, same body as before) or can no longer apply it (409 `no_active_turn`, as when no turn runs).
The wait lasts until the turn's next iteration starts, usually the running model call and its tool calls
([TRN-75](areas/turn-pipeline-steering.md#trn-75)).

Nothing has to be done for the admin UI: its composer clears a steer at once, keeps taking further ones while it
waits and puts the text back when the answer is 409. A script or integration that calls the route directly should
allow for that wait and treat 409 as "send it as a new turn"; a caller that gives up before the answer withdraws the
message.

## Next release — `NODE_ENV`, the master keys and the password policy in `kernel/.env` now take effect (#2971)

With the bundled `docker-compose.yaml`, `NODE_ENV`, `VAULT_KEY`, `CREDENTIAL_KEYCHAIN_KEY` and
`AUTH_PASSWORD_POLICY` in `kernel/.env` were ignored until now: the compose file replaced them with
values from the shell or the project-root `.env`, or with an empty string and `development`. They
now reach the kernel. A value in the shell or the project-root `.env` still wins, so an install
that sets them there behaves as before. The new file `kernel/compose.host.env` belongs to the
compose file; keep both in step when you copy the compose file somewhere else.

**Check `kernel/.env` before you update** if you use the compose file. Look at each of the four
variables on its own: a line in `kernel/.env` matters for every variable that the shell or the
project-root `.env` does not set, also when another of the four is set there.

```bash
grep -E '^(NODE_ENV|VAULT_KEY|CREDENTIAL_KEYCHAIN_KEY|AUTH_PASSWORD_POLICY)=.' kernel/.env
docker compose logs middleware | grep 'master key'      # "dev file" or "GENERATED" = a dev key is in use
```

- **`VAULT_KEY` or `CREDENTIAL_KEYCHAIN_KEY` has a value, and the log says `dev file` or `GENERATED` for
  that key.** Your
  vault and keychain are encrypted with the dev keys on the data volume, not with the keys in
  `kernel/.env`. After the update the kernel would use the keys from the file: it cannot read the
  existing vault and stops at boot, and stored credentials become unreadable. There is no re-keying
  tool. Replace the two values with the keys actually in use, then update:

  ```bash
  docker compose exec middleware cat /data/.dev-vault.key                  # → VAULT_KEY
  docker compose exec middleware cat /data/.dev-credential-keychain.key    # → CREDENTIAL_KEYCHAIN_KEY
  ```

  The key files stay on the data volume beside the vault. On an install with nothing to keep you
  can instead start over with your own keys (`docker compose down -v` deletes all data).
- **`NODE_ENV=production` is set.** The kernel now runs in production mode. It refuses to boot
  without both keys and no longer reads the dev key files, also when the two key lines are empty:
  on an existing install, copy the dev keys into `VAULT_KEY` and `CREDENTIAL_KEYCHAIN_KEY` as
  shown above before you update. Local passwords follow the strict policy unless
  `AUTH_PASSWORD_POLICY=relaxed` is set, and `/api/dev` is loopback-only.
- **`AUTH_PASSWORD_POLICY=strict` is set.** It now applies. Existing accounts keep signing in; an
  account whose password is below the policy is marked in the user list at its next sign-in.

Empty key lines such as `VAULT_KEY=` from `.env.example` change nothing. An empty `NODE_ENV=` line
is different: it replaces the stack's `development` default, and the password policy becomes
strict unless `AUTH_PASSWORD_POLICY` says otherwise. Remove such a line. An update through
Admin → Update keeps the container's current environment; the new values apply at the next
`docker compose up -d` with the updated compose file.

## Next release — a deleted web chat stays deleted, and a chat started through the chat API is stored

Two changes to `POST /api/chat`, `POST /api/chat/stream` and `PUT /api/chat/sessions/:id`. Nothing has to
be done; clients of the chat API should know them.

- A web chat that its owner deleted is not created again. A turn, an upload or a save for its id
  answers `410` with `error: "chat_deleted"` to the owner, and `404 not_found` to every other account.
  Before, a browser tab that still showed the chat brought it back with all its messages. The id of a
  deleted chat cannot be used for a new chat; use a new id. The web UI does not yet show its own notice
  for `chat_deleted`: until it does, the turn in the stale tab fails with the error, and a reload
  removes the chat there.
- A chat that a signed-in client starts with a turn, without saving it first, is now stored on that turn:
  it belongs to the account, is pinned to the agent that answered, appears in `GET /api/chat/sessions`
  and receives its turns. A later turn naming another agent answers `409 agent_mismatch`, and another
  account's turn with the same `sessionId` answers `404 not_found`. Before, both ran in the same
  transcript. Chats that were started this way before the update get their owner and pin on their next
  turn, from whichever account sends it first.

## Next release — turns without a reported zone use `PROACTIVE_TIMEZONE`

A turn whose channel reports no time zone (Slack, Discord, WhatsApp, Telegram, Teams when the client sends no
`localTimezone`, API clients, the web chat without its `idaria-tz` cookie) used to read its date and clock time in the fixed zone `Europe/Berlin` until now, while the routines and
triggers it created used `PROACTIVE_TIMEZONE`. The default fallback zone of such a turn is now `PROACTIVE_TIMEZONE`,
so the answer and the routine name the same clock. An invalid `PROACTIVE_TIMEZONE` now means UTC for these turns too
(as it already did for routines and triggers), and the kernel logs a warning at boot.

The Teams and Telegram plugins stated `Europe/Berlin` for such turns themselves; their next releases leave the zone
out, so update them as well to get the instance zone there.

Earlier turns recalled into the context (the chat's recent turns, related turns, the session briefing) and the times
in `query_knowledge_graph` results now show their time in the turn's zone with its name, for example `2026-12-11 09:28 (Europe/Berlin)`, instead of a bare UTC
timestamp. Nothing is migrated: the stored times stay UTC.

Nothing has to be done when `PROACTIVE_TIMEZONE` is unset or `Europe/Berlin`. With any other value, answers to
turns without a reported zone now give the time in that zone; check that it is the zone your users are in.

## Next release — `IDARIA_VERSION` in `kernel/.env` no longer changes the reported version

`/health` and Admin → Update now report the version stamped into the running kernel image,
whatever `IDARIA_VERSION` says in the container's environment. Before, a line in `kernel/.env`
replaced it, so the page could offer an update to the release already running, or none at all.

Nothing has to be done. A leftover `IDARIA_VERSION` line in `kernel/.env` has no effect and can
go; pin a release in the project-root `.env` or the shell. If you build your own kernel image,
pass the version as `--build-arg IDARIA_VERSION=vX.Y.Z`: setting the variable only when the
container starts no longer works, and the image reports `unknown`.

## Next release — a routine created in a one-to-one messenger chat runs in that chat (routines migration 0018)

A routine a person set up in a messenger chat (Telegram, Teams, Slack, …) ran as the raw channel id of that
person, not as the person. Where the channel identity is linked to an account, everything the run read from the
person's own chats belonged to the account, the run's only reader did not, and the chat received only the
discretion notice ("… nicht alle hier diese Informationen kennen dürfen") instead of the reminder. The run was still
recorded as `ok`.

Routines migration 0018 adds `routines.chat_origin`; it runs with the update and nothing has to be done for it. A
routine created from now on in a one-to-one chat with the agent keeps that chat and runs there as the same person as
a chat turn: the account link is read at every run, so removing the link takes effect at the next run.

To know before you update:

- **Routines created before this release keep the old behaviour.** The chat cannot be reconstructed for them. Ask
  the agent in the chat to delete the routine and create it again (an identical create of a routine that still
  exists returns the existing one unchanged).
- **A withheld run is now a failed run.** The chat still gets the notice, but the run history and the routine's last
  run show `error` with "the answer was withheld by discretion", and it counts towards the routine's circuit breaker,
  which pauses a routine that keeps failing. Routines that silently delivered only the notice will show up there.
- **Routines created in a group chat or channel are unchanged.** A run has no roster of the chat, so it keeps running
  as before, as the raw channel id of its creator: it uses its tools, and where that identity is linked to an account,
  what it reads from the account's own chats is withheld (now recorded as a failed run, see above).

## Next release — generated files of a deleted chat are deleted later when they could not be at once

When a chat or a person is deleted while the plugin that made a generated file (Office, Diagrams) is
inactive, or its bucket refuses the delete, the file stays as before, but its row in
`generated_objects` is now marked (new column `released_at`, core migration 0163, applied on boot).
The kernel retries such files when the plugin is active again, at boot and every 15 minutes, and logs a line
for each producer that could not delete. `DELETE /api/chat/sessions/:id` answers with
`warnings: [{ code: "generated_files_pending", params: { count } }]` when files are left pending.

Nothing has to be done. Files left pending by a chat deleted before this release carry no mark;
they go with a memory purge of the person, a second `DELETE` of the chat, or the bucket lifecycle rule.

## Next release — disabling a sign-in method signs out the sessions signed in with it (#2975)

A session now stands only while the sign-in method it was signed in with is active. Before, switching a method
off under Access → Sign-in methods stopped new sign-ins and renewals, but a session that already existed kept
working until it expired, up to 4 hours later, and could switch the method back on.

Nothing has to be done. Know two things:

- **After the update, sessions of a method that is not active end.** If `local` or `entra` is switched off, or
  is no longer in `AUTH_PROVIDERS` or lost its configuration, anyone still signed in with it is sent to the
  login page on the next request and signs in with an active method.
- **Switching a method back on brings its unexpired sessions back.** To end them for good, disable the accounts,
  or rotate the session signing key and restart every kernel process (a running kernel keeps the key it loaded
  at start). With several kernel replicas, the ones that did not take the toggle follow
  at their next start, as they already do for new sign-ins.

A kernel started without Postgres has no sign-in methods and no accounts, so it checks neither: a session whose
signature is still valid passes there, as before.

## Next release — OpenAI agents call the Responses API

The built-in OpenAI provider now calls `POST /v1/responses` instead of `/v1/chat/completions`
(ADR 0486). Agents on reasoning models such as `gpt-6.1-sol` failed every turn with a 400 on Chat
Completions; they now answer with tools and the model's own reasoning. Requests are sent with
`store: false`, so OpenAI keeps no copy of the conversation, as before. Mistral, Ollama, vLLM,
Azure and plugin providers such as MiniMax keep Chat Completions.

Nothing has to be done with an unrestricted OpenAI key. A **restricted** key (permissions set per
endpoint in the OpenAI dashboard) needs write access to *Responses* (`/v1/responses`); without it
every OpenAI turn fails with a 401 or 403, although the key still shows as verified, because the
check only lists models. A provider plugin can pin an endpoint with `quirks.api`
(`chat-completions` or `responses`) in its `llm_provider` block; one that registers under the id
`openai` without it calls the Responses API too.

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

## Next release — Stop in the web chat stops the turn on the server (#3172, #3173)

The web chat's Stop button now calls the new route `POST /api/chat/stop`: no further model or tool call runs, and
the turn ends with its partial answer marked as stopped, in the chat and in the agent's memory. A closed connection
(reload, closed tab) still lets the turn finish. Resetting a chat now stops a turn still running in it first. The
Stop button needs an idaria Admin build that calls the route; an older UI keeps closing only its connection.

Nothing has to be done on a single instance. With several kernel instances behind a load balancer, a stop reaches
only the instance running the turn: route a chat's requests to one instance (sticky sessions), as steering already
needs.

Plugin authors: `@idaria/channel-sdk` 0.6.1 adds the optional `stopped: true` on the `done` stream event. A
consumer that ignores it renders the partial answer as an ordinary one.

## Next release — a sign-in method without its settings is listed as not configured

- `GET /api/v1/admin/auth/providers` now also returns a method that
  `AUTH_PROVIDERS` names but that could not start because its settings are
  unset. With the default `AUTH_PROVIDERS=local,entra` and no
  `MICROSOFT_APP_ID`, `MICROSOFT_APP_PASSWORD` and `MICROSOFT_APP_TENANT_ID`,
  the list has an `entra` row with `configured: false`, `active: false` and
  `missing_settings` (the names of the unset variables). Before, the row was
  absent. A client that offers "enable" for every inactive row should skip rows
  with `configured: false`.
- Enabling such a method answers `409 admin_auth.not_configured` and names the
  missing variables, instead of `409 admin_auth.not_in_whitelist`. That code
  remains for an id that is not in `AUTH_PROVIDERS`.
- Nothing to do: sign-in itself is unchanged, and a method without its settings
  still cannot be enabled. To use Microsoft sign-in, set the three variables
  and restart. No schema change and no new environment variable.

## Next release — Web Search recommends the privacy mode "Bypass"

In the default privacy mode "Shielded" the Privacy Shield masks every web search hit, so an agent cannot name a fact
from a hit or cite its source; it shows the hit list instead. The Web Search plugin (0.2.3) now recommends "Bypass"
on its install form and tells the model to point to the hit list when it only gets a digest.

Nothing changes on its own: an installed Web Search plugin keeps its privacy mode. If agents should answer research
questions with facts and source links, open the Web Search plugin in the admin UI and set the privacy mode to
"Bypass". The hits then reach the language model unmasked.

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

## Next release — under the Privacy Shield an agent reads its helpers' prose answers masked

A helper that answers in prose, without interning a dataset or running a bypassed tool, used to reach
the agent's model only as a `[privacy-shield-v4]` digest, so the agent could not read what the
helper said or could not do. The agent's model now reads that answer as the helper's model wrote it,
with the shield's free-text detectors (identity patterns, the administrator's deny-list, the name
detector when it is wired) replacing every hit with `[masked:<type>]`, the same way a lead reads a
team member's answer. This holds for agents on the `claude-cli` provider too, where every helper
answer is read this way. The answer is still interned whole when it is longer than 12,000 characters
or the shield cannot redact it; a long-running helper's deferred `_start`/`_status` tools are
unchanged. The masking cannot be undone, so an answer that quotes such a value, for example an
e-mail address the helper repeated, shows `[masked:email]` to the person. Nothing has to be done; a
name the detectors miss can now reach the agent's model, so keep the deny-list current if helpers
handle names you must keep out.

## Next release — the Claude CLI profile is always isolated (#2835)

- Every Claude CLI spawn now runs in the isolated profile, also on a macOS
  keychain login, where `auto` used to keep the inherited home. On such a
  machine, sign in to the subscription once more in Settings.
- **`IDARIA_CLI_PROFILE=inherit` is gone and refuses the boot** with
  `inherit was removed (#2835)`. Remove the setting; `auto` and `isolated`
  still parse and mean the same. Server images set `CLAUDE_CONFIG_DIR` and
  are unaffected.
- No schema change and no new environment variable.

## Next release — a replayed answer can name its speaker (`@idaria/channel-sdk` 0.6.0)

`ChatTurnInput.priorTurns` entries are typed as the new `PriorTurn` and take an optional `speaker`
(the `Speaker` the channel received with that answer). The agent runtime replays an answer whose
speaker is another agent, or `system`, as that speaker's message instead of the answering agent's own
turn ([CHN-47](areas/channels-adapters.md#chn-47)). The change is additive: an entry without a
speaker is replayed as before, and an older kernel ignores the field. `ChatHistoryTurn` (both SDK
history types) takes the same optional `speaker`. A new symbol makes this a minor release
([PLG-35](areas/plugin-platform-services.md#plg-35)): a plugin that peers on `@idaria/channel-sdk`
`^0.5.0` keeps working, but has to widen its range (for example `^0.5.0 || ^0.6.0`) to build
against 0.6.0.

Nothing has to be done on the server. A channel plugin that keeps one history per chat while the
person switches agents (`/agent`) should store the speaker with each answer and pass it on; the
Telegram plugin does from its next release.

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

## Next release — several diagrams or files of one answer arrive in the order the answer names them

When the agent builds two diagrams or two Office files in one step, they used to arrive in the order they were
finished, so the quicker one came first whatever the answer text said. They now arrive in the order the agent asked for
them ([TLS-20](areas/builtin-tools.md#tls-20)). Nothing has to be done. `@idaria/plugin-api` 2.5.0 adds the optional
`NativeToolCallContext.callSequence`; a plugin that collects outputs for its own attachment sink sorts them by it, and
one that does not keeps the order in which its handlers finished, as before. A file or diagram a helper agent built
has no place among the agent's own calls and stays where it arrived.

## Next release — earlier chats show open plans again

The "From earlier chats" block lists under "Open plans" an earlier plan of the same agent whose turn ended before every
step ran, with its resume point at the first unreached step. Until now every completed turn closed such steps and the
section stayed empty, so after the update plans already stored come back there when a message matches them. Nothing has
to be done. `@idaria/plugin-api` 2.4.0 adds `PLAN_STEP_NOT_REACHED_EVIDENCE` and `isUnfinishedPlanStep`, and a
graph provider's `listRecentPlans({ openOnly: true })` now also returns a plan with such a step; a plugin that ships its
own graph provider follows that.

A turn that fails before writing its Turn (a model error, a blocked mask, a client that leaves), or whose Turn write fails, now keeps its discretion
labels under its run id and stamps its plan with that id and whether it ran unshielded (ADR 0489). Such a plan comes
back under "Open plans" with discretion and under a Privacy Shield when the checks allow it; plans of turns that failed
before the update carry no stamp and stay out there. No schema change and nothing to configure. A plugin that ships
its own graph provider stores `PlanIngest.failedTurn`, applies `isPlanProtectedByFailedTurn` under a shield and leaves
out a plan stamped `unprotected`, or such plans stay out as before.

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

## Next release — web search runs in turns that recalled another chat

The bundled Web Search plugin (`@idaria/plugin-web-search` 0.2.3) declares
`web_search` a read. Until now it declared nothing, so the discretion check
treated it like a write and refused it in every turn that recalled another chat
not everyone may read, including a Telegram or Teams chat of the same person.
It now runs there. Its query goes to Tavily or Brave as before and can now
carry what the turn recalled from that other chat (accepted, rule
[PRV-23](areas/privacy-attachments.md#prv-23)).

A tool call that is still refused now ends its error text, which the trace
shows, with `Reason for the administrator:`, the reason codes
(`integration_undeclared`, `integration_readership`, …) and the plugin or MCP
server. Rule [AGT-75](areas/agent-model-consultation.md#agt-75) says which
declared readership lets such a call through.

Readerships can now be declared and removed in the admin UI: the pane
"Readership" on an installed plugin's page (Capabilities › Plugins), which also
explains which reader set allows what. Until now only the API could.

Nothing has to be done. If you had declared a readership for
`@idaria/plugin-web-search` only to get web search back (for example an empty reader set),
you can remove it there or with `DELETE /api/v1/admin/discretion/readerships/%40idaria%2Fplugin-web-search`.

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
  `.github/actions/kernel-setup`; `docs/middleware-agent-handoff.md` (now deleted).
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

## Before switching the fact check from `shadow` to `enforce`

`enforce` withholds an answer the fact check found wrong or could not run on: `blocked`, `unavailable`, or an
`approved_with_disclaimer` whose every check that ran failed. It releases the rest, unconfirmed claims included
(`approved_with_disclaimer` otherwise, and `skipped` with any reason). The table does not record whether every check of
a disclaimer failed, so run `shadow` first and read the withheld share as a range:

```sql
SELECT count(*) FILTER (WHERE status IN ('blocked', 'unavailable')) AS withheld_at_least,
       count(*) FILTER (WHERE status IN ('blocked', 'unavailable', 'approved_with_disclaimer')) AS withheld_at_most,
       count(*) AS checked
  FROM fact_check_verdicts
 WHERE mode = 'shadow' AND created_at >= '<start of the shadow period>';
```

Two things the rows do not show. Behind the Privacy Shield, `shadow` writes no row for an answer the fact check
may not see, and `enforce` withholds it; such a turn logs `[fact-check/service] verification skipped run=<id>:
<reason>`. Add the lines whose reason is not `server-rendered system data` to both withheld counts and to `checked`
(a system-data answer has a `skipped` row already and is released). And `shadow` runs no correction retry, which can
turn a `blocked` answer into a delivered one, so treat the range as an estimate.

Release notes of versions before v0.210.0 are in git history and in the GitHub Releases.
Upgrading from before v0.200.2 with the canvas: install `@idaria/ui-channel` together with
`@idaria/ui-orchestrator`; without the channel the advertised canvas path `/idaria-ui/canvas` answers 404.
An instance still on the old product names: before its first idaria boot, with the kernel stopped, run the instance
migration from commit `77df970a` (`scripts/rebrand/migrate-instance.mjs` and its runbook); booting first leaves the
old-name data unreachable.

## Keeping this guide current

Add a section per minor version as part of the release process. Even a short
stub beats a blank page: record renamed env vars, schema migrations, and
removed config keys while they are fresh.
