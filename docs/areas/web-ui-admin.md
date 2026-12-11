# Web UI — rules (workflows, the MCP Control Center, access, privacy, memory and system pages)

<!-- Part 5 of the web-ui spec; see web-ui.md for the parts. UI paths are relative to the idaria-admin root at the
pinned commit, kernel paths to `middleware/`. The kernel halves are in the conductor, mcp, auth, privacy and memory
specs. -->

**Code:** idaria-admin `src/features/{flows,mcp,access,privacy,system,knowledge,dashboard}/`

## Workflows

<a id="wui-28"></a>**WUI-28** — The designer offers trigger kinds `manual`, `event`, `cron`, `webhook` and `workflow`,
never `channel` or `agent`; a stored graph with one of those shows a refusal notice and must be changed. The trigger
field is free text with suggestions, and so is a template's event slot in the instantiation form. The designer reads
the published zones of a workflow's schedules and has a zone field (a new expression defaults to UTC); the run history
shows the zone recorded at dispatch (`triggerSource.timezone`, `UTC` when none). Node and edge captions, bands and the
fields the designer does not edit follow [CON-17](conductor-results.md#con-17); `human.notifyOnOpen` round-trips through
the graph JSON even though the step editor does not offer it. The instantiation form renders one control per slot of
the template, `people` slots included, and one per value-slot type (duration, schedule with zone, number, option list,
person picker). Known deviation: see [#2934](https://github.com/byte5ai/idaria/issues/2934).
*Source: ADR 0042; ADR 0250; ADR 0252; ADR 0416; ADR 0417; ADR 0422; ADR 0435.*

<a id="wui-29"></a>**WUI-29** — The canvas marks each node with its step status and the `summary` numbers of the latest
run, or of a run the administrator picks (or none, for editing); no status is stored on the graph, and the run picker names
the run shown (time, status, id). The run view shows the phase chain and per step the positions with status, person,
fields and history, the messages, the step list and the raw context; positions and messages are read through the paged
items route, never in one answer. When a step's `personalDataRemovedAt` is set, the view says personal data was removed
after the retention period, and when `contentRemovedAt` is set it says "removed after N days" instead of showing an
emptied run as if it had always been empty. Item `status` and message `outcome` values are identifiers whose wording the
UI owns in every language, and a result label map resolves in the reader's locale with `en` as fallback (the UI that
resolves maps ships before any plugin sends one). The run view shows the source run of a follow-up and the follow-ups of
a run (from `triggerSource`), and a step's added discretion labels and a refused egress by reason. A workflow incident
shows as a badge in the workflow list and on the canvas, a counter in the navigation (acknowledged incidents still
count), an acknowledge action and, for category `auth`, a link to the connection: "Reconnect" enters the catalogue
wizard at sign-in for a catalogue server, any other server opens its own page. The causes `trigger_cycle`,
`trigger_chain_too_deep` and `trigger_rate_limited` are worded. Known deviation: see [#2935](https://github.com/byte5ai/idaria/issues/2935).
*Source: ADR 0417; ADR 0419; ADR 0434; ADR 0435; ADR 0438; ADR 0443.*

<a id="wui-30"></a>**WUI-30** — Before a portable template is published, the template editor asks the author to confirm
keeping the action inputs that hold an HTTP(S) URL (the derivation returns them as `urlInputStepIds`). The template
gallery sends the version shown on its card as `reviewedVersion` when approving or rejecting, so a version published
meanwhile is refused (`409`) instead of reviewed unseen ([CON-15](conductor-runs.md#con-15)). Known deviation: see [#2936](https://github.com/byte5ai/idaria/issues/2936).
*Source: ADR 0252; ADR 0253.*

## The MCP Control Center

<a id="wui-31"></a>**WUI-31** — The Control Center shows the resolved OAuth client-acquisition mode and why
([MCP-40](mcp-oauth.md#mcp-40)), why a stored token no longer counts (`tokenInvalid`: `expired`, `refresh_failed`,
`rejected`), and reads the `{ revocation }` body of a disconnect to say when access may still be live at the provider
([MCP-26](mcp-oauth.md#mcp-26)). Before switching a server to `service` the UI asks, naming the scope (chats, routines,
workflows) and that the switch applies to the whole server and is audited, and only then sends `confirm: true`; the
Conductor connect dialog says the same. Under `service` the UI shows that the authorization is shared and asks before
Connect or Disconnect replaces or removes it for all callers ([MCP-27](mcp-oauth.md#mcp-27)). The header editor marks
secret headers (stored in the vault, never shown again), keeps the stored value for a blank secret and recommends a
header over a key in the endpoint URL ([MCP-14](mcp-servers.md#mcp-14)). The add-server stdio hint and a stdio
catalogue card show the isolated or the shared-user wording according to `stdioIsolated`, and the form names a broken
isolation switch (`stdioIsolationError`) before a Discover runs into it ([MCP-19](mcp-servers.md#mcp-19)). On
`409 binding_exists` the bindings pane shows the stored binding in a confirm dialog and resends with `replace: true`; a
binding whose key cannot authenticate gets a "Key inactive" badge, never "Active" ([MCP-35](mcp-public.md#mcp-35)).
Known deviation: see [#2937](https://github.com/byte5ai/idaria/issues/2937).
*Source: ADR 0007; ADR 0168; ADR 0208; ADR 0210; ADR 0211; ADR 0213; ADR 0270.*

<a id="wui-32"></a>**WUI-32** — The catalogue wizard has five steps: service (the endpoint and the check result), sign-in
(the sign-in as the user offered after `recommended_sign_in_mode`, a shared sign-in confirmed with `confirm: true`, OAuth by link
completed only by its starter, the token state), test (`tools/list`, then the entry's reading test tools through
`POST …/mcp-servers/:id/catalog-test`, the outcome read from the typed `status`), grant (the plugin and its tool list;
no agent and no direct workflow action) and continue (the server written into the plugin's `mcp_server` setting and the
workflow template opened). The check result shows `verified` as "checked in the catalog", with "vendor verified" as its
own mark; `mismatch` with the failed checks by name and connect refused; `unavailable` as "could not be checked" with a
retry, connect refused until a check is `verified`. When the kernel reports `catalog_unavailable` or
`no_catalog_source` the wizard offers entering the address by hand and says the server was not checked against the
catalogue and is not vouched for as the vendor's. A checked Hub entry, an MCP source hit and an address typed by hand are
marked apart wherever servers are listed, and the plugin grants view shows declared MCP dependencies, granted tools per
server and `missing[]` ([PLG-89](plugin-platform-scopes.md#plg-89)). The builder chat turns a catalogue hit for
`missingCapabilities[].suggestedQuery` into one card per service that opens the wizard, only where the kernel reports
the catalogue; without a hit each item keeps its plain way to connect, and an installed plugin with an unmet MCP
dependency produces the same card. Known deviation: see [#2938](https://github.com/byte5ai/idaria/issues/2938).
*Source: ADR 0418.*

## Access

<a id="wui-33"></a>**WUI-33** — The UI bounces to `/login` only on a 401; a `503 auth.unavailable` is transient. It reads
the password lengths and mode from the kernel (`GET /api/v1/admin/auth/password-policy`, `password_policy` on
`/auth/providers`), warns while the mode is relaxed and keeps no length constants of its own (a fallback of 8–1024 only
for a kernel that publishes no policy); the user list shows `password_below_policy_since`
([AUT-28](auth-identity.md#aut-28)). The account page shows the account's idaria user id and points to the memory
purge with it, and the delete dialog states that the person's memory and data remain and points to the purge
(offboarding is purge, then delete). A "Directory" page shows the sync state per tenant with "Sync now", a people list
(search, status), per person the web login, linked channel identities and connected MCP servers, unlink and revoke, and
the pointer to the user purge. The ask inbox shows the asking agent and the declared service, and the grant list the
agent binding, before any surface creates personal credentials; the credentials page lists credentials (metadata only)
and offers revoke per `can_revoke` and grant revoke per `can_revoke_grants`. What an administrator sees of a channel failure
is the code, the plugin's sentence, the time and the plugin, never raw platform text. Known deviation: see [#2939](https://github.com/byte5ai/idaria/issues/2939).
*Source: ADR 0106; ADR 0186; ADR 0290; ADR 0300; ADR 0360; ADR 0394; ADR 0396; ADR 0406.*

## Privacy pages

<a id="wui-34"></a>**WUI-34** — When the shield is not active (`shield_active: false`, or forced without a running Privacy Shield plugin,
`shield_forced`) the dashboard says so; nothing stops the instance. Under the org clamp (`IDARIA_PRIVACY_FORCE_SHIELDED`)
the plugin privacy picker shows a lock and the stored mode. The UI flags an AI-disclosure posture that deviates from the
default (level or visible-marker frequency) and stays quiet in the delivered state or when the posture cannot be read.
The field-classification page lives at `/privacy/fields`; it shows a declared field's `declaredBy`
([PRV-30](privacy-tools.md#prv-30)), its help says that the identity booster (C0) detects no names, so a released field
that holds names sends them to the model, and "Release anyway" for a field rated personal asks for an explicit
confirmation with a warning (identity patterns and `piiFields` stay masked). idaria Admin shows the Art. 28 GDPR
third-party disclosure for a provider when `requiresAvvDisclosure ?? true`, and the stronger no-DPA warning when
`subscriptionNotice`. Known deviation: see [#2940](https://github.com/byte5ai/idaria/issues/2940).
*Source: ADR 0084; ADR 0089; ADR 0091; ADR 0092; ADR 0430.*

## Memory, knowledge and system pages

<a id="wui-35"></a>**WUI-35** — The memory purge is driven from `/system/storage#memory-purge` (`/system/danger-zone`
redirects there): preview first, then delete with the typed confirmation. The page lists owner-less entries with rules
marked, deletes them one by one, and says that a deleted rule whose file still exists returns at the next sync. "Active
backend" and the `/memory` badge read `current`; while a restart is pending the memory-backend page shows the saved
choice (`desired`) apart from the running backend ([MEM-25](memory-purge.md#mem-25)). The contradiction and duplicate
pages disable a resolution that keeps a side which no longer exists (the kernel answers `409 keeper_missing`). The
retired-turns pane offers the lift only for reasons `memory_deleted` and `discretion`. The routines page names each
schedule's time zone. The usage page shows calls without a price as "price unknown" and outside the totals, the
subscription call count, and a converted EUR figure only with its rate and date. A single sandbox teardown is confirmed
twice. Known deviation: see [#2941](https://github.com/byte5ai/idaria/issues/2941).
*Source: ADR 0088; ADR 0120; ADR 0185; ADR 0190; ADR 0192; ADR 0240; ADR 0263; ADR 0361.*
