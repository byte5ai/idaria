# Builder, sandbox and extension — rules

<!-- Part 1 of the builder spec. Parts: builder.md (agent computer, published apps,
self-extension, plugin UI, skills, issue reporting, dev endpoints), builder-plugin-builder.md
(the Plugin Builder: drafts, builds, previews, publish). Rule ids are unique across the parts. -->

**Code:** `kernel/packages/harness-sandbox`, `kernel/packages/harness-publish`,
`…/harness-agent-runtime/src/tools` (`executeTool.ts`, `publishTool.ts`, `publishAccess.ts`,
`sandboxScopeKey.ts`), `kernel/src/routes/adminSandboxes.ts`, `kernel/src/plugins/selfExtension`,
`kernel/src/routes/pluginUiStatic.ts`, `kernel/assets/plugin-ui`, `kernel/src/services/skill*.ts`,
`kernel/src/routes/skillPromotion.ts`, `kernel/src/issues`, `kernel/src/plugins/builder` (issue
reporting), `kernel/src/routes/graphRouterMounts.ts`
**Decisions:** [ADR-0055](../adr/0055-agent-computer-is-a-docker-sandbox-per-scope.md) an agent's computer is a Docker
container per scope, [ADR-0065](../adr/0065-plugin-self-extension-is-operator-gated-and-non-escalating.md) self-extension,
[ADR-0066](../adr/0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md) plugin UI as a same-origin static bundle

## The agent's computer

<a id="bld-1"></a>**BLD-1** — Agent-issued commands never run in the kernel process; they run only
through the `Sandbox` contract (`run`, `read`, `write`, `list`, `teardown`; `provision({ scopeKey, profile })`
idempotent per scope). Optional abilities (process sessions, backup, blob staging) are found only by type
guards; the Docker backend offers none. The default profile is closed: `persistent: false`, `egress: false`
(`docker run --network none`), `processSessions: false`, `maxRunSeconds: 60`, `maxOutputBytes` 1 MiB; a
caller opts in to more. One container per scope, `idaria-sbx-<sha256(scopeKey)[0:24]>`, re-attached after a
restart without a database; image `alpine:3.20`, work dir `/workspace`. The scope key is the turn's
session scope; an unscoped turn gets `unscoped:<turnId>`; a turn without an id is refused.
*Source: ADR 0055.*

<a id="bld-2"></a>**BLD-2** — Every container gets memory 512 MiB (also the swap ceiling), 1 CPU and 256
processes, per field from the agent runtime's setup field (`sandbox_memory_mb`, `sandbox_cpus`,
`sandbox_pids_limit`), else `IDARIA_SANDBOX_*`, else the default. There is no "unlimited": a value outside
Docker's real range (memory 6–1,048,576 MiB, CPUs 0.01–1,024, pids 1–4,194,304) falls to the next source.
An existing container gets the current limits by `docker update`, and `docker inspect` must show each in
force or `provision()` throws and runs nothing. Paths are clamped (absolute paths, NUL and escapes refused,
never re-rooted); `timeoutSeconds` is clamped down to `maxRunSeconds`.
*Source: ADR 0055.*

<a id="bld-3"></a>**BLD-3** — `execute` is registered only with `sandbox_execute_enabled === true` on the
agent runtime plugin (default off). Before touching a sandbox it applies `defaultCommandPolicy()` (recursive
`rm`, force-push, destructive SQL, fork bombs, pipe-to-shell). The dispatch-time `guardToolCommands` reads
`TurnContextValue.commandPolicy`, which no kernel code sets, so only this floor applies. An
unresolvable policy, a `require_approval` decision and a command that cannot be fully normalised are
refusals (there is no approval flow). `execute` declares no `writeCapabilities`; its effects are untyped and
not deduplicated on replay. Stub tests assert the exact `docker` argv; real-container tests behind
`SANDBOX_DOCKER_TEST=1` prove blocked egress and limits.
*Source: ADR 0055.*

<a id="bld-4"></a>**BLD-4** — With a graph pool, one `PostgresSandboxRegistry` serves the Docker backends
of `execute` and `publish`; `provision` drops a cached handle whose row is gone (a failed registry read
keeps it) or whose container `docker ps` no longer lists (a probe that could not run keeps it), and creates a
new container. No sweep runs on a schedule: `POST /api/v1/admin/sandboxes/reap` (`idleMinutes` 5 minutes to 30
days, optional dry run) removes idle non-persistent sandboxes; `POST /api/v1/admin/sandboxes/teardown {
scopeKey }` removes one, persistent or not (`docker rm -f` only for a valid container name; an unknown
container counts as removed; another failure keeps the row, `502 sandbox_admin.teardown_failed`). Both
write `sandbox.reap` / `sandbox.teardown` audit rows with scope keys only. A teardown first deletes the registry row
and writes `sandbox.teardown` in one transaction ([AUT-114](auth-api.md#aut-114)), then removes the container: a
failed step answers 500 and has removed nothing, so a retry never meets a replacement container; after a commit of
unknown outcome the container goes only when the row is gone. A failed removal puts the row back with a second
`sandbox.teardown` row (`after.removed: false`). Accepted: when that also fails the container runs without a row
until its scope's next provision registers it again. The sweep's `sandbox.reap` row records a Docker action and stays best
effort. Without a pool the router answers 503.
*Source: ADR 0361; ADR 0055; ADR 0482.*
Tested by: `test/adminSandboxesRoute.test.ts` › ADR 0482 — a failing audit row answers 500 and keeps the registry row · a failing audit row removes no container, so a repeated teardown cannot meet a replacement · a failed docker rm puts the row back as it was and records that nothing was removed · a commit whose outcome is unknown removes the container only when the row is gone
Tested by: `test/adminStepTransactions.pg.test.ts` › a sandbox registry delete rolls back with its audit row
Tested by: `test/sandbox/dockerSandboxRegistry.test.ts` › re-provisions a cached scope whose container is gone while its row stayed

<a id="bld-5"></a>**BLD-5** — Accepted by the maintainers: the kernel needs a `docker` CLI and daemon,
which is host-level power; isolation is by kernel namespaces, not a VM; without an administrator idle containers
accumulate; a teardown racing a provision in another process can leave a stray row or container until the
next provision or sweep; an administrator can remove a persistent sandbox and its files.
*Source: ADR 0055; ADR 0361.*

<a id="bld-31"></a>**BLD-31** — One builder, `dockerResourceLimitArgs()`, gives the limit flags to both `docker run`
sites (`DockerSandboxBackend.runContainer`, `DockerPublishRuntime.deploy`) and to `docker update`; it re-validates its
input and renders plain digits, never exponent notation. When the limits are not in force after `docker run` or a
re-attach's `docker update` (`resourceLimitsNotInForce()`: `Memory`/`MemorySwap`, CPU from `NanoCpus` or
`CpuQuota`/`CpuPeriod`, `PidsLimit`; absent, `null`, `0`, `-1` or looser fails, stricter passes), or update or inspect
fails, `provision()` throws and `execute`/`publish` run nothing: an existing container is stopped (`docker stop -t 0`)
and kept with its files, never replaced (the next request tries the update again; `docker rm -f` gives the scope a
new one; not after an overlapping provision of the same scope cached a handle first: that process returns the cached
handle without an update, also after `docker rm -f`, until a registry read finds the scope's row gone, or a restart); a
container the call just created is removed. A failed stop or removal still throws, says so in error and
log, and takes no further action; after a CLI timeout (SIGKILL of the CLI only) the daemon may still finish the
stop or removal, so the container's state is unknown. Log line and error name the container and each missing limit
with its numbers, or the failed `docker update`/`docker inspect` step (exit code or timeout), never Docker's output. The agent runtime reads the limits once and logs them at boot on the
`sandbox_execute_enabled=true` / `sandbox_publish_enabled=true` line. Accepted: `DockerPublishRuntime.deploy` reads
no `docker inspect`, so a publish container on a host lacking a cgroup controller starts without that limit.
*Source: ADR 0055.*

## Published apps

<a id="bld-6"></a>**BLD-6** — `publish` and `publish_rollback` are registered only with
`sandbox_publish_enabled === true`, independent of `execute`; `appId` is `^[a-z0-9][a-z0-9-]*$`; the store
is Postgres with a graph pool, else memory. `publish()` reads the tree through the sandbox only
(traversal-clamped, at most 2,000 files and depth 32, else `PublishTreeTooLargeError`, never truncated),
records a new version, deploys it, and only then moves the pointer; a failed deploy leaves the version row
and the pointer. Publishing deploys the app and serves nothing ([BLD-7](#bld-7)). Versions are immutable (`PublishStore` has no update or delete), numbered atomically per
`appId`, never deduplicated (`dirHash` is for audit). `rollbackTo` only flips the pointer to an existing
version.
*Source: ADR 0067.*

<a id="bld-7"></a>**BLD-7** — One container per `(appId, version)`, named deterministically (deploying an
existing version is a no-op), with one Docker volume per `appId` at `/data` (`DATA_DIR`) kept across
versions, image `node:20-alpine` with a Node entrypoint, a host port on `127.0.0.1` assigned by Docker, and
the sandbox resource ceilings. Apps have no route: the kernel has no gateway, so a published app is
reachable only from the host. The owner is the scope that
published version 1 and always passes; other scopes need `publish:write:<appId>` (redeploy, rollback)
in the grant store, the only capability checked (`publish:read:<appId>` gates nothing while apps have
no route); a denial wins; an unresolved lookup or a scope
that is no principal is a denial. Accepted: old version containers are never stopped; a container that predates the resource limits keeps
running without them until a new version replaces it; only a
`personal:<userId>` scope can hold a grant (role grants resolve to nothing); without Postgres the version
history is lost on restart while containers run.
*Source: ADR 0067.*

<a id="bld-32"></a>**BLD-32** — `publish` and `publish_rollback` check ownership on every call; without a `GrantStore`
there is no share to hold, so only the owner and the first publish of a fresh `appId` pass. The first-publish pass
holds with or without one and is not reserved: the check and the version insert are separate steps, so two scopes
publishing a fresh `appId` at once both deploy; the one holding version 1 is the owner, the other is refused later
unless it holds `publish:write:<appId>` and no denial. `publish_rollback` on a fresh `appId` passes the same way and
`rollbackTo` sets the pointer without a second check, so a version 1 another scope creates in between can be made
live by a non-owner ([#3108](https://github.com/byte5ai/idaria/issues/3108)).
*Source: ADR 0067.*

## Self-extension

<a id="bld-8"></a>**BLD-8** — A plugin may propose to extend itself; a proposal carries no code: *spec* (1
to 100 JSON patches against its own `AgentSpec`, Builder-made plugins) or *template* (id and params of an
`ExtensionTemplate` the plugin exports in `selfExtend.templates`, with the sub-surface it `requires`).
Before a person sees it, the escalation guard reduces the spec to its permission surface (`depends_on`,
graph reads, writes and entity systems, helper calls, models, `network.outbound`, `web_scanner`,
`external_reads`, privacy class); the proposed surface must be a wildcard-aware subset of the current one,
and unprovable coverage is widening. A widening is `denied_escalation` and never `pending`; a patch changing
`/id` is `invalid_spec`; a template's `requires` must be covered by the installed manifest.
*Source: ADR 0065.*

<a id="bld-9"></a>**BLD-9** — Administrator gate: `pending → approved → installed | install_failed`, or `denied`;
narrowing patches on approval must stay within the proposed surface (`NarrowingWidensError`). Agents may
only ask: the kernel tool `request_self_extension` (registered for every agent) submits template proposals
as `pending`, at most 5 pending per plugin, and notifies; spec proposals come only through administrator routes.
The model can tell the outcomes apart behind the Privacy Shield: a filed proposal is a JSON receipt (`status`
`pending_approval`, proposal, plugin and template id; never the rationale or the params) it reads in clear
([PRV-21](privacy-attachments.md#prv-21)); every refusal (already pending, limit reached, denied, invalid) is an
`Error:` text with the reason, redacted like any tool error ([PRV-27](privacy-tools.md#prv-27)).
Spec path: a new draft with the approved spec, then the Builder install; template path: an
`ApprovedExtension` in `data/self-extensions.json`, replayed into the plugin's `selfExtend.apply(ctx)` on
every activation with the same scoped `ctx` as `activate()`; the package stays read-only. New tools run through
the same per-call privacy and tool dispatch as every other tool. Audit events
`proposed`, `denied_escalation`, `invalid_spec`, `approved`, `narrowed`, `denied_by_admin`, `installed`,
`install_failed`, append-only with a sequence. Accepted: proposals and the trail live in memory (only
approved template extensions persist); the surface still names retired concepts and a new permission
dimension not added to it is invisible to the guard; the guard proves the manifest, not the code.
*Source: ADR 0065.*
Tested by: `test/agentRuntime/selfExtensionResultReadable.test.ts` › a filed proposal is a readable receipt without the rationale · a template that is already pending is a readable error · the pending cap is a readable error

## Plugin UI

<a id="bld-10"></a>**BLD-10** — A plugin UI bundle lives under `ui/` and is served at `GET /p/<pluginId>/ui/…`;
the plugin links its host page with `ctx.uiRoutes.registerNav` (`href: /plugin-ui/<id>`). One static
handler decides file safety: decoded paths with `..` or NUL refused, containment and realpath checked, no
listing, an extension allow-list that sets `Content-Type`. No plugin stylesheet: `.css` is not allowed in a
ZIP; a plugin links the kernel's generated stylesheet (`/api/_harness/plugin-ui.css`, host path
`/bot-api/_harness/plugin-ui.css`, alias `admin-ui.css`), generated by
`kernel/scripts/build-plugin-ui-css.mjs` from `kernel/assets/plugin-ui/src/` into the committed
`plugin-ui.css` (`npm run plugin-ui:css:check` fails on drift in CI). Only the listed utility classes exist;
arbitrary Tailwind values in compiled `.js`/`.mjs` are rejected at ingest.
*Source: ADR 0066; ADR 0364; ADR 0367.*

<a id="bld-11"></a>**BLD-11** — The bundle's response carries CSP `default-src 'none'; script-src 'self';
style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; form-action 'none'; base-uri
'none'; frame-ancestors 'self'`; SVG is served inert (`default-src 'none'; style-src 'unsafe-inline';
sandbox`). Every stylesheet rule reads custom properties; the roles contract is
`kernel/assets/plugin-ui/host-theme-roles.json` (version 1: colour roles, `--font-sans`, `--font-mono`,
`--radius-*`, `--shadow-*`, `--harness-admin-max-width`, `--harness-admin-padding`; removing or renaming a
role raises the version), each with a kernel fallback (`pluginUiHostThemeRoles.test.ts`), so a host setting
none renders the kernel's fallback theme. Ingest rejects a `style` attribute, a `<style>` element or an `<h1>` in
`ui/**/*.html` and `setAttribute('style', …)` in `ui/**/*.{js,mjs}` (`package.ui_markup`); a plugin UI
renders no page title. `.harness-btn--primary` takes its text from `--accent-fg`.
*Source: ADR 0066; ADR 0367.*

<a id="bld-12"></a>**BLD-12** — Trust model: the same origin adds nothing a malicious plugin author lacks,
because the server half runs in-process. Accepted: a browser-only compromise of a plugin UI inherits the
administrator's same-origin admin surface (no CSRF layer); with `allow-scripts` and `allow-same-origin` the frame
can remove its own sandbox; the vocabulary is closed; a host themes colours, type, radii and shadows only;
a plugin relying on inline styles is refused at its next upload. When plugin server code is actually
sandboxed, serving bundles from a distinct origin becomes mandatory.
*Source: ADR 0066; ADR 0367.*

<a id="bld-29"></a>**BLD-29** — A generated plugin with UI routes keeps its browser page on `session` and adds a
Teams tab at `/p/<slug>/teams`: a data-free `public` shell plus a `teams-sso` data router whose first middleware
refuses a request without `req.teamsSsoUser`; its manifest requires `compat.core >=2.0 <3.0` (`TEAMS_SSO_MIN_CORE`)
([AUT-41](auth-gates.md#aut-41)).
*Source: ADR 0114.*

## Skills

<a id="bld-13"></a>**BLD-13** — Skill import brings text only (SKILL.md body, frontmatter, resource files as
data), as preview (`dryRun`) then confirm, converging on a content hash (`unchanged` for identical content);
unrepresentable frontmatter lines are reported. The deterministic `skillGuard` (bilingual codes
`instruction_override`, `system_prompt_reference`, `tool_coercion`, `data_exfiltration`, `hidden_content`,
`credential_harvest`, `silent_permission_escalation`) only warns. Verdict: none → `no_signals`; one or two →
`flagged`; three or more, or `data_exfiltration`, `credential_harvest`, `silent_permission_escalation` →
`high_risk`. The model scan runs only on an explicit administrator action (`POST …/skills/:id/verdict/llm-scan`)
as an admin job, never from a GET; the worse of both counts; bodies over 20,000 characters are
`too_large_to_scan`; order `no_signals` < `pending` < `scan_failed` < `too_large_to_scan` < `flagged` <
`high_risk`; a failed scan stores `scan_failed:<code>` and logs provider text only on the server.
Acknowledgement is per `(content_hash, verifier_version)` with who and when; a description that differs
from the frontmatter is part of the hash. Accepted: nothing stops attaching a `high_risk` skill, and there is no policy for who may acknowledge a
verdict (every account is an administrator); the regex
layer is easy to evade; a rolling deploy can hold two verifier versions.
*Source: ADR 0061.*

<a id="bld-14"></a>**BLD-14** — `skills.owner_scope` is a `personal`, `group` or `org` scope (`NULL` =
legacy, unowned). Group or organisation ownership comes only by promoting a published skill that has an
owner (`POST /api/v1/admin/skills/:skillId/promote`, mounted with a graph pool, any administrator session,
audited `skill.promote`; else `409 skill_promotion.not_eligible`, unknown `404 skill_promotion.not_found`).
The row is read `FOR UPDATE`, re-signed and audited in one transaction (ADR 0482); a failed audit write answers 500
and the skill keeps its owner scope.
The manifest is signed: `canonicalSkillManifest` fixes `slug`, `name`, `ownerScope`, `status`, `contentHash`,
`requiredCapabilities` (deduplicated, sorted by code point, never case-folded) as `key=value` lines (a
change breaks the signing format, locked by a byte-exact test); HMAC-SHA256 with a vault key under
`core:skills`, kept separate from the session key, compared in constant time; promotion re-signs. `frontmatter.requiredCapabilities` is the one source of what a skill needs
(malformed → `SkillManifestError`). An actor of kind `system` may not write skills (`403
skill_promotion.automation_blocked`). The lifecycle transitions and personal owner assignment exist in
the store without a production caller (the promotion tests use them to set a skill up); there is no
name resolution across scopes and no skill sharing. Accepted: any administrator may promote; rotating the key invalidates
every signature; `skills.slug` stays globally unique.
*Source: ADR 0068.*

## Issue reporting

<a id="bld-15"></a>**BLD-15** — The administrator flow under `/api/v1/issues` is session-gated with no public
callback or client secret: GitHub device authorization with the public client id (`GITHUB_OAUTH_CLIENT_ID`
overrides), scope `public_repo`; the `device_code` stays on the server, one flow per administrator, polling at
GitHub's interval. `POST /preview` lets the model rewrite the note into an English title and body; `POST
/create` files it under the administrator's account. A diagnostics excerpt never reaches the model, which
is only told that a block will be appended, so it does not ask for it; the excerpt is
redacted in full, tail-cut to 8 KB and appended collapsed. The administrator's note is redacted (credentials, e-mail
addresses and other PII, internal URLs, home paths) before it reaches the model, and the filed title and body get the
same redaction, then mention, reference and HTML defanging.
*Source: ADR 0069.*
Tested by: `test/issues/issueReformulator.test.ts` › tells the model about an attached diagnostics block, and only then
Tested by: `test/issues/issuesRouter.test.ts` › preview echoes a sanitized, collapsed diagnostics block without sending it to the LLM

<a id="bld-16"></a>**BLD-16** — The Builder's `idaria_report_core_bug` drops what is the draft's own
problem; only platform-pointing failures with a model classification `Platform` at confidence ≥ 0.7 reach a
person. A fingerprint (normalised frame path plus error code) is looked up first (unauthenticated reads,
ETag, 1-hour cache, back-off on 403). At most 3 submissions per administrator per 24 hours. The sanitizer
replaces secrets, e-mail addresses, IBANs, internal hosts and private addresses with
`[REDACTED:<kind>]` and cuts at 64 KB; the administrator approves exactly that text. Default path: a pre-filled
`issues/new` URL the administrator submits, confirmed afterwards by label and fingerprint marker; direct path
only with `GITHUB_APP_ID`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_INSTALLATION_ID` and an upstream on the
allow-list (`byte5ai/idaria`), after confirmation. `githubIssueCreator.ts` is the only write path (no token
logged, no response echoed, no PAT). A filed issue becomes a tracked workaround so a paused draft resumes
when it closes. Accepted: `public_repo` is wide and the token does not expire; the sanitizer reduces, not
replaces, review; a fork falls back to browser submit; flows are in memory.
*Source: ADR 0069.*

## Dev endpoints

<a id="bld-17"></a>**BLD-17** — `/api/dev` (graph browser and plugin dev routes such as the memory browser)
is loopback-only when `DEV_ENDPOINTS_LOOPBACK_ONLY` (default `false`) or `NODE_ENV === 'production'`; the
image bakes `NODE_ENV=production`, compose sets `development`; the boot log says `loopback-only`. Accepted
by the owner: a reverse proxy on the same host makes every request loopback (keep `DEV_ENDPOINTS_ENABLED`
off there); the rule follows `NODE_ENV`, which an instance can override.
*Source: ADR 0260.*

## The workflow builder

<a id="bld-30"></a>**BLD-30** — The workflow builder agent only proposes templates: at most three visible templates
(`MAX_TEMPLATE_PROPOSALS`), prefills checked server-side (declared slot keys only; ref values must resolve against the
live known refs; text values plain strings; a stripped guess renders as an empty field); nothing is instantiated from chat.
It leaves person slots unfilled: a named person goes into `people` as written for a directory lookup and the administrator
picks.
*Source: ADR 0132; ADR 0252.*
