# Web UI — rules (the admin repository and its pin, the runtime contract, design, not-found pages, capability gating)

<!-- Part 1 of the web-ui spec; the parts are web-ui.md, web-ui-chat.md (the web chat), web-ui-agents.md (agents),
web-ui-plugins.md (plugins, plugin UI host, builder, language) and web-ui-admin.md (workflows, MCP, access, privacy,
memory and system pages). idaria Admin lives in
`byte5ai/idaria-admin`; its rules bind that repository at the commit `admin-ui.json` pins, and they bind the kernel
routes the UI uses. UI paths are relative to the idaria-admin root, kernel paths to `kernel/`. -->

**Code:** idaria-admin `src/lib/core/{api,middleware-proxy,public-scheme,session-token,security-headers}.ts`,
`src/proxy.ts`, `scripts/runtime/{idaria-server,canvas-ws-proxy}.mjs`, `design/tokens.json`, `src/app/`,
`src/lib/operator-capabilities.ts`; kernel `admin-ui.json`, `scripts/admin-ui-checkout.mjs`,
`kernel/src/routes/adminCapabilities.ts`
**Decisions:** [ADR-0364](../adr/0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md) idaria Admin in its own repository

## Repository and pin

<a id="wui-1"></a>**WUI-1** — The idaria Admin source lives in `byte5ai/idaria-admin`; `web-ui/` is not part of this
repository (`/web-ui/` is gitignored and is only a checkout at the pin). `admin-ui.json` at the repository root names
the admin repository and one full 40-character commit (`{ "repository": "byte5ai/idaria-admin", "ref": "<sha>" }`):
the UI this kernel commit ships, and the compatibility statement that the UI's API layer matches this kernel. ADRs whose
UI half lived in `web-ui/` keep their kernel half binding here; their UI half is the admin repository's to keep. The UI
runtime contract is unchanged by the move: Next.js standalone, its own `Dockerfile` at the admin repository root, entry
`idaria-server.mjs`, port 3000, `MIDDLEWARE_URL` (read at runtime), `WEB_UI_PUBLIC_SCHEME`, `UI_FRAME_ANCESTORS`, the
`IDARIA_VERSION` build stamp, `/health`, the `/bot-api/*` and `/p/*` proxies, the `/idaria-ui/canvas` WebSocket relay
and `/.well-known/idaria-ui`. Accepted by the owner: a UI fix reaches users only through a pin bump in the kernel, merged
as `feat:`/`fix:`, and the next release a code owner cuts; the pin is the only compatibility statement, and no test in this repository
runs the UI against the kernel.
*Source: ADR 0364.*

## The browser's only origin

<a id="wui-2"></a>**WUI-2** — Browser code calls relative `/bot-api/*`; the route handlers `bot-api/[[...path]]` and
`p/[[...path]]` forward to the kernel's `/api` and `/p` through `createMiddlewareProxy`. Server Components call
`MIDDLEWARE_URL` directly, not through their own Next server. `MIDDLEWARE_URL` (default `http://localhost:3979`) is read
inside the handler per request, never at build time or module scope; the `Dockerfile` has no build argument for it,
and no `rewrites()` cover `/bot-api` or `/p` (only the static pairing-discovery rewrite remains). Response headers are
set per request in `proxy.ts`, not in `next.config.ts`, so `UI_FRAME_ANCESTORS` works on a prebuilt image. The proxy
drops hop-by-hop headers and `host`, discards an inbound `x-forwarded-proto` and sets `publicScheme()`
(`WEB_UI_PUBLIC_SCHEME`: `https` only when it says so, else `http`), replaces `x-forwarded-host` with the received
`Host`, strips `Expect`, passes redirects through (`redirect: 'manual'`), re-appends `Set-Cookie` values one by one and
passes streaming bodies through untouched; a body over `PROXY_MAX_BODY_BYTES` is `413 upload.too_large` and a failed
relay `502`. WebSockets are relayed below Next: `idaria-server.mjs` takes the upgrade of exactly `/idaria-ui/canvas`
and relays it to `MIDDLEWARE_URL` with cookies; every other upgrade stays Next's. A surface that must be framed belongs
under `/p/*` or `/bot-api/*`, whose headers the kernel sets; that exemption from the UI's security headers must not
be widened. The kernel's `requireAuth` stays the only authority on a session ([AUT-48](auth-ownership.md#aut-48)).
Accepted by the maintainers: every API call takes a second hop, and the proxy keeps header, cookie and streaming
semantics right by hand; a second upgrade path would need its own relay.
*Source: ADR 0161; ADR 0364.*

<a id="wui-3"></a>**WUI-3** — The login gate in `proxy.ts` is decode-only: it redirects to `/login?return=<path+query>`
(302) unless the `idaria_session` cookie holds a well-formed, unexpired JWT (`exp`), verifies no signature, and deletes a
stale or malformed cookie. The public allowlist is closed: `/login`, `/setup`, `/bot-api/v1/auth/*`, `/_next/*`,
`/health`, `/favicon.ico`, `/icon.svg`, `/fonts/*` (no `..` or `%` in the path), the pairing descriptor
`/.well-known/idaria-ui` and its handler path (exact match), `/p/*` (Teams tabs frame it without an idaria cookie), and,
outside production, `/design-kit/*`. Accepted by the owner: `/icon.svg`, `/fonts/*` and `/design-kit/*` are static,
data-free assets, so serving them without a session reveals nothing. Accepted by the maintainers: the gate proves
only that the browser holds something shaped like a live session; a forged cookie renders the page shell and then
fails on every API call.
*Source: ADR 0161.*

<a id="wui-36"></a>**WUI-36** — Every administrator page answers with `Content-Security-Policy: frame-ancestors 'none';
object-src 'none'; base-uri 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff` and `Referrer-Policy:
strict-origin-when-cross-origin`, set by `proxy.ts` from `security-headers.ts` per request (never in `next.config.ts`).
`UI_FRAME_ANCESTORS` (read per request) replaces `'none'` with a space-separated list of CSP sources (`'self'`, scheme or
host sources) and then drops `X-Frame-Options`; an unset, empty or lone `'none'` value is the default; a value with any
other token (`;`, `,`, another keyword, a control character, `'none'` beside others) is ignored with one warning per value
and the default stays. `/p`, `/p/*`, `/bot-api` and `/bot-api/*` (segment-exact) get none of these: the kernel sets the
headers of what is framed there. There is no `script-src` or `style-src`.
Tested by: idaria-admin `src/lib/core/security-headers.test.ts` › defaults to no framing at all, nosniff and a cross-origin-safe referrer policy · uses the override as the frame-ancestors source list and drops X-Frame-Options · falls back to the default for an invalid override and warns once per value · never touches a framed proxy response, even one that already carries its own policy
*Source: ADR 0161.*

<a id="wui-37"></a>**WUI-37** — The pairing descriptor (`/.well-known/idaria-ui` and `/pairing-discovery`, exempt from the
login gate by exact match, defined once in `pairing-discovery-paths.ts`) carries no secret, token, key or per-user data;
it names the instance (`IDARIA_UI_INSTANCE_NAME`, else the host), `wsUrl` (`IDARIA_UI_PUBLIC_WS_URL`, else the request host
plus the canvas path) and the sign-in providers. Every answer is `Cache-Control: no-store`. The provider list is read from
the kernel with a 5 s deadline; when it cannot be read (unreachable, late, error status, no list) the answer is `503 {
code: 'pairing.auth_unavailable' }` with `Retry-After: 5`, never `auth.mode: 'none'`, which is answered only for a list the
kernel returned empty. A login-gate exemption lifts only that gate: a path proxied to `/api` still needs its own kernel
public-path entry, and each exemption has a case in `src/proxy.test.ts`.
Tested by: idaria-admin `src/app/pairing-discovery/route.test.ts` › marks the descriptor no-store, because it echoes the caller host · reports auth.mode none only when the middleware lists no providers · answers 503, not auth.mode none, when the middleware is unreachable · stops waiting for a middleware that accepts the connection and never answers
*Source: ADR 0161.*

## Design

<a id="wui-4"></a>**WUI-4** — The idaria Admin theme has one token source of truth in the admin repository:
`design/tokens.json` generates `src/app/tokens.css` (never edited by hand), with flat role names that components
consume. Day and night are forced with `data-theme="day|night"` plus `color-scheme`; the light temperature (2700,
4500, 6500 K, `data-light`) follows the page path. A TypeScript token mirror exists only where CSS variables do not
reach; surfaces that must follow the live theme read custom properties through `getComputedStyle`. The kernel route
`ui-prefs` still stores `palette` (`lagoon`, `petrol`, `atelier`) and `appearance` (`system`, `light`, `dark`) per
user, and the UI maps temperature to palette only for plugin frames. Plugin UIs follow the host theme
([BLD-10](builder.md#bld-10)).
*Source: ADR 0155; ADR 0364.*

## Not-found pages

<a id="wui-5"></a>**WUI-5** — The app root has no `loading.tsx` and no root `<Suspense>`, and no loading boundary sits in
or above a page that calls `notFound()`. A detail page answers 404 by a server-side probe before streaming: it counts
as missing only on a kernel 404 whose body names a known code; a bare 404, 401, 5xx or a timeout renders the page.
The plugin UI host `plugin-ui/[pluginId]/page.tsx` validates the id, asks the kernel whether a bundle exists and
calls `notFound()` itself; only a 404 from the kernel (`plugin_ui_not_found`) means absent, so an outage never shows
as a not-found page. The plugin pages `capabilities/plugins/[id]` and its install page probe the store and count as
missing only on `store.plugin_not_found`; `capabilities/plugin-data/[id]` has no probe, since the kernel answers an
inventory for any id. Accepted by the maintainers: a detail page that can call
`notFound()` shows no skeleton while it loads.
*Source: ADR 0160.*

## Capability gating

<a id="wui-6"></a>**WUI-6** — `GET /api/v1/admin/capabilities` (session-gated, `Cache-Control: no-store`) answers
`{ capabilities: { teamsChannel, teamsProvisioner, teamsSignIn, entraDirectory, entraSignIn } }`, all booleans; a
failed probe answers `500 { code: 'capabilities.unavailable' }`. Each flag is derived once, from the feature route's
own check and wiring (`adminCapabilityProbes`): `teamsChannel` = an installed channel plugin acts for `teams`
(`registeredChannelTypes`); `teamsProvisioner` = `teamsProvisioner@1` published and the identity store and job runner
wired (Postgres); `teamsSignIn` = that, plus the provisioner publishes the delegated sign-in and the sign-in service is
wired; `entraDirectory` = the directory route mounted (Postgres) and a source registered or a tenant synced before;
`entraSignIn` = the Entra auth provider active. Flags gate presentation, never access: every feature route keeps its own
check, a missing flag makes no route refuse and a present flag grants nothing. A new flag is added only with a feature
whose surfaces need it; Slack, Discord and Telegram stay ungated. Accepted by the owner: UI and kernel must keep this
contract in step.
*Source: ADR 0398.*

<a id="wui-7"></a>**WUI-7** — The UI loads the summary once in its shell and fails open: when it cannot be loaded (older
kernel, 500, network, a malformed or partial answer; 2 s timeout) it shows everything it showed before. Gated surfaces:
the Directory nav entry (`entraDirectory`); the tenant Teams sign-in section, the agent's Teams identity panes, the
Teams pane of the identity tab and the moderator readiness request for a Teams identity (`teamsProvisioner`, so an
integration too old for the delegated sign-in still shows its upgrade hint); Teams-specific peer hints (`teamsChannel` /
`teamsProvisioner`); the Entra hint on the users page (`entraSignIn`). The agent tab that holds the Teams identity and
other channels' own bots is called "Channels", and only its Teams part is gated. A bookmarked page whose capability is
missing shows one "not set up on this instance" state with a link to the store, not an error or an empty
table. The Microsoft screens stay in the core UI; moving them into the plugins needs a new record superseding ADR 0398
together with the parts of ADR 0134 and ADR 0300 that place these flows in the kernel (review by 2027-06-07, earlier
if the plugin UI host gains a slot inside a core page or a second vendor needs the same gated screens). In exactly the
two places hidden when `teamsProvisioner` is `false` (the Teams part of the "Channels" tab, the tenant Teams sign-in
section) the UI shows one "Connect Microsoft Teams" card instead, reading the existing flag (no new flag or route; no
card when the summary failed). The card is a link, not an action: it says Teams needs `@idaria/channel-teams` and
`@idaria/integration-microsoft365` and links to their store entries (`/capabilities/plugins/<id>`): the channel
plugin while `teamsChannel` is false, the integration always (the flags cannot tell an inactive integration from a missing
one). It installs nothing, its texts are en/de, and it covers Teams only (Entra keeps the not-set-up state). Accepted by the owner: hidden features are less discoverable on a fresh install; the
core UI keeps Microsoft-specific screens and a Microsoft-specific card, and vendor neutrality is postponed.
*Source: ADR 0398; ADR 0412.*
