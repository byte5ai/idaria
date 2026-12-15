# Changelog

**Frozen on 2026-12-15. Do not add entries.**

GitHub Releases are idaria's changelog: each release's notes are generated from
the Conventional Commit subjects since the previous tag
([CIP-11](areas/ci-process.md#cip-11)). What an operator must do when
updating is in [`upgrading.md`](upgrading.md).

This file keeps the history up to the freeze. The hand-written entries from
2026-07-06 to 2026-12-03 (v0.143.0 to v0.257.0) are in git history, in
`docs/changelog-journal-2026-07-06-to-2026-12-03.md` as of commit 77df970a6;
the version sections for those releases are generated from the commit subjects.

---

## [Unreleased] — after v0.316.1, as of the freeze

### Removed — feature specs, spec-kit scaffolding and dead root files (2026-12-15)

The folder `specs/` (ten feature specs), the spec-kit scaffolding `.specify/` with its constitution, and the template
`script/setup` are gone. The rules had already moved into the area specs (ADR 0451); the feature specs had gone stale,
mixed normative text with handoff notes, and the constitution had drifted while still binding as written. ADR 0157 now
records worktrees, squash-merged pull requests and rules in the area specs, with the spec-driven workflow moved to its
considered options; CIP-7 and DOC-23 change with it, and the glossary is the only source of its definitions. Their last
version is at commit `368dcb24`; a path `specs/…` in a code comment, an applied migration or a changelog names the file
there. The one feature-spec file a test reads, the plugin UI vocabulary, moved to `docs/plugin-ui-vocabulary.md`. The
hook is activated with `git config core.hooksPath .hooks`. Also removed: the empty root `package-lock.json` (a stub
named `odoo-bot` with no `package.json`), `scripts/upload-skill.sh` (it packed a `skills/` folder that no longer
exists) and `scripts/landing-metrics.mjs` (measured the merge queue that ADR 0437 switched off).

### Upgrade guide keeps the next release and the last two released versions

`docs/upgrading.md` drops the notes for versions before v0.210.0 (about 9,500 words); git history and the GitHub Releases keep them. The fact check's `shadow`-to-`enforce` calibration query, which those notes held, now has its own section, with the current table `fact_check_verdicts` and log prefix `[fact-check/service]`.

### AGENTS.md and the docs index are short, with a word budget

`AGENTS.md` drops from 3,600 to about 900 words: its sections on moderators, channel-triggered workflows, tool
callers and execution scopes restated ADRs 0023 to 0032, which `REDIRECTS.md` lists as removed and whose rules live in
the area specs. `docs/README.md` becomes a short map. New rule DOC-32 caps every file directly under `docs/` at 4,000
words and `AGENTS.md` at 1,500, enforced by `adrIndexGuard.test.ts`, with `CHANGELOG.md`, `upgrading.md`,
`terminology.md` and two public guides exempt.

### `docs/security-architecture.md` is now a section index

The security document (101k words) is replaced by a table that maps each old section number, such as `§10m`, to the
area-spec rules that now hold it, so the citations in code comments, tests and upgrade notes still resolve. Its
binding statements moved into the area specs in the rule-move PRs of the docs cleanup. `docsClaimsGuard.test.ts` now
reads the area specs instead of the security document; PRV-7, PRV-60, AUT-8 and TRN-46 name the identifiers it checks.
DOC-11 and DOC-23 say what the file still is.

### Turn-pipeline rules moved from the handoff and the security doc into the area specs

The binding statements of the turn sections of `docs/kernel-agent-handoff.md` and of `docs/security-architecture.md` §5-2, §7c and §10t that the turn-pipeline spec did not yet hold are now rules TRN-45 to TRN-72: fact-check configuration, trigger, extraction, badges, binding, telemetry, withholding and evidence (new part `docs/areas/turn-pipeline-fact-check.md`, TRN-45 to TRN-55), the fact-check stream contract, silent turns, side-channel data and the fast lane's decision model, direct plans, MCP reads and data-plan check (TRN-56 to TRN-62), the replay ledger, commit-on-delivery, turn-start overlap, boundary precedence and answer verbosity (TRN-63 to TRN-67), and degraded-turn callers, the CLI contract, the routines producer, the execution admin route and the run-trace counters (TRN-68 to TRN-72).

### Privacy rules moved from the handoff into the area specs

The binding privacy statements of `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` (§5-1, §6a–6f, §7b, §10zd, §10zi) that no spec held yet are now rules PRV-38 to PRV-68 in the privacy specs, with the new part `docs/areas/privacy-classification.md` for the field classification routes and auto-approval (PRV-50 to PRV-57).

### Plugin runtime rules moved from the handoff into the area specs

The binding statements of the plugin-runtime sections of `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` (§3b, §5, §5a, §5b, §5b-1, §5b-1a, §5c, §10u, §10zj) that no spec held yet are now rules: PLG-180 to PLG-192, PLG-194 and PLG-195 (reserved tool names, the consent revision, `piiFields`, `agentEnvelope@1`, `agentDirectory@1`, admin jobs and model passthrough, kept object-key prefixes, channel-turn attestation, purge SQL hygiene, and in the new part `plugin-platform-runtime.md` plugin navigation, public-path claims, agent templates, `ctx.http` redirects, per-agent plugin tool grants, the provider key mirror), BLD-31 to BLD-38 (sandbox limit failures, publish ownership, Builder access scopes, public paths, legacy drafts, preview draft agents, one turn per draft and stop, draft deletion) and TLS-13 to TLS-15 (tools offered per turn, calendar tools, no cached formula values). BLD-29 and PLG-97 now state the Builder's `compat.core` floor `>=2.0 <3.0`.

### Plugin install and sandbox rules move from the handoff into the area specs

The binding statements of the handoff's plugin sections and §4/§10s of the security architecture that no spec held yet are now rules: PLG-137 to PLG-146, PLG-148, PLG-149 and PLG-152 to PLG-154 in the new part `plugin-platform-install.md` (readiness and connection checks, versions, the store, grants to agents), PLG-155, PLG-160, PLG-161, PLG-163 and PLG-164 in `plugin-platform-access.md` (egress guard, routines integration, reserved caller ids, `invoke('memory')`, tool results), PLG-166 to PLG-168 in `plugin-platform-io.md` and PLG-170 in `plugin-platform-data.md`. No behaviour change.

### Ops rules from the handoff and the security architecture moved into the area specs

The binding MCP, deployment and CI statements of `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` §4a, §10f and §10p that no area spec held yet are now rules: MCP-51 to MCP-62 (route input, outbound refusals, discovery and re-scan, model tool names, tool-list cache, timeout variables, input-card scrub, knowledge-graph ingestion, OAuth callback page, plugin grant route, public `serverInfo`, stdio argv), DEP-19 to DEP-22 in the new part `docs/areas/deployment-ops.md` (Postgres wait at boot, `checks.database`, the release lookup, the self-update control network) and CIP-15 and CIP-16 (audit leg steps, test switches).

### Models rules moved from the handoff and the security doc into the area specs

The binding statements of the handoff's subscription-CLI, provider-assignment, embedding-reactivation, usage-ledger and model-gateway sections and of security-architecture §3a and §10a now stand as rules MOD-32 to MOD-61 in `docs/areas/models.md`, `docs/areas/models-gateway.md` and the new part `docs/areas/models-subscription.md`.

### Memory rules moved from the handoff and security docs into the area specs

The memory rules still binding in `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` (§6, §8a-1, §8b,
§10j, §10q) now stand in the memory specs as MEM-43 to MEM-60: dataset routes, import and ids (MEM-43–45), graph tool
views and `members` ownership (MEM-46, MEM-47), exact entity lookup, memory paging, auto-merge and the graph backfill
(MEM-48–51), scope grammar, model-facing paths, promotion and the context browser (MEM-52–55), purge selection and answer
(MEM-56, MEM-57), the filesystem object store (MEM-58), database notifications (MEM-59) and SCRAM-only connections
(MEM-60).

### Conductor rules moved from the handoff and the security doc into the area specs

The binding Conductor statements of `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` (§7, §7a, §7d,
§10r, §10zg, §10zh, §10zk) that no spec held yet are now rules CON-42 to CON-73: inbound and outbound webhooks
(CON-42–48), schedule zones, group administration, template routes, plugin templates, run tokens, response schemas and
timers (CON-49–57), publish validation, builder templates and people search, default bot, ephemeral run state, boot order,
conductor-only update confirmation (CON-58–66), run failure causes, reserved context keys, run and delete routes, the
typed-result purge (CON-67–71) and the label purge and fail-closed reads (CON-72–73); CON-16 now states that a kept
schedule row without a declared zone keeps its zone.

### Channel and admin UI rules moved from the handoff into the area specs

The binding statements of the handoff's bot, channel and chat sections and of security-architecture §10g, §10h, §10zc and §10zf that no spec held yet are now rules, checked against the code: CHN-30 to CHN-34 (bot keys, the identity provider contract, the bot admin routes, registered channel types, deliveries through an agent's own bot), CHN-35 (WebSocket path ownership and lifetime), CHN-36 (`dispatch_service`), CHN-37 (the API channel's directory rows), CHN-38 to CHN-41 (group chats and targeted sends, directory member caps, canvas surface events, a turn's channel kind), CHN-42 and CHN-43 (Teams identity provisioning and its error detail), CHN-44 (the web chat mirror strips runtime notes), WUI-36 (admin UI response headers) and WUI-37 (the pairing descriptor). No behaviour change.

### Auth spec takes the session, renewal, sign-out and sign-in limiter rules from the handoff

The binding statements of the handoff's session renewal, server-side revocation, first-user setup and password sign-in sections and of security-architecture §10b, §10d, §10e, §10k, §10l and §10m now stand as rules in the auth spec: AUT-59 to AUT-65 in the new part `docs/areas/auth-sessions.md` (sign-out, renewal and minting, live channel sockets and builder event streams, kernel return paths, setup details) and AUT-66, AUT-67 in `docs/areas/auth-gates.md` (sign-in refusals, audit overflow, client address parsing, the device cookie).

### Auth rules moved from the handoff and security docs into the area specs

The still-binding statements of the credential, API-key, audit, ADMIN_TOKEN and vault sections of
`kernel-agent-handoff.md` and `security-architecture.md` are now rules AUT-100, AUT-103 to AUT-105 and AUT-107 to AUT-113 in `auth-secrets.md`,
`auth-api.md` and the new part `auth-credentials-agents.md` (broker wire details and the agent tools).

### Agent and moderator rules moved from the handoff into the area specs

The binding statements of the agent-model and moderator sections of `docs/kernel-agent-handoff.md` and of
`docs/security-architecture.md` §5d, §5e, §10z and §10za that no spec held yet are now rules: AGT-156 to AGT-179 in the
new part `docs/areas/agent-model-runtime-agent.md` (selection, identity layer, helpers, admin agent routes, availability
groups, audience floor, triggers, routines and routine actor scoping), AGT-180 to AGT-183 in
`docs/areas/agent-model-consultation.md` (consult offer and budgets, the consulted run's envelope, discretion context
keys, readerships) and FAC-29 to FAC-36 in the new part `docs/areas/facilitators-kernel-agent.md` (engine binding,
omissions, chat messages, own-bot send, engine turns, readiness). AGT-120, AGT-124 and AGT-178 were made more precise.

### Removed — the one-time rebrand instance migration

Every instance has moved to the idaria names, so `scripts/rebrand/migrate-instance.mjs`, its modules in `scripts/rebrand/instance/`, its tests in `kernel/test/rebrand/` and the runbook `docs/rebrand-instance-migration.md` are deleted, as ADR 0362 planned ("runs once and can then be deleted"). The codemod `scripts/rebrand/rebrand-idaria.mjs` and the old-brand gate stay. DOC-4 names the tool only as its last version in git history, DEP-16 no longer names it, and the allow-list entries of the vocabulary guards and of `rebrand-exceptions.json` that existed only for its tests are gone. An instance still on the old names runs the tool and runbook from commit `77df970a` with the kernel stopped, before its first idaria boot; booting first leaves the old-name data unreachable.

### Removed — frozen journal, proposals, plans and analyses leave `docs/`

The changelog journal of 2026-07-06 to 2026-12-03, the cross-channel memory RFC (never built), the idaria UI plans, the dev-platform wave manifests, the competitive analyses and the empty RCA folder are gone from `docs/`. None of them stated what holds (DOC-12); together they were about 200k words an agent could load by mistake. Git history keeps them. CIP-11 and DEP-16 no longer name the journal or `docs/dev-platform/`, and AGENTS.md drops the journal from the reading order.

### The changelog fold keeps fragment links working

A fragment's relative links start in `docs/changelog.d/`, so a folded `](../adr/…)` pointed one directory above
`docs/`. `generate-changelog.mjs fold` now drops one `../` from each relative link it moves, and the six broken ADR
links of the 2026-12-14 fold are corrected.

### Removed — `docs/kernel-agent-handoff.md`; `docs/architecture.md` is the one-page map

The 115,000-word handoff document is deleted. Its binding statements moved into the area specs first (AGT, FAC, PLG, BLD, TLS, TRN, MOD, CON, CHN, WUI, MEM, AUT, PRV, MCP, DEP and CIP rules added on 2026-12-14); the rest was build history, backlog and descriptions of code. `docs/architecture.md` now holds the components, code layout, turn flow and commands in under 1,000 words. AGENTS.md sends new routes, tools and defaults to the area specs and env vars to `kernel/.env.example`, DOC-23 and DEP-16 no longer name the handoff, and code comments that cited it point to the rule that holds the statement.

### Comments around the user create race say only what the code cannot

The comments added with the `409 admin_users.email_in_use` answer for a lost concurrent create carried an issue number and repeated what the code shows. They now name the race and nothing else. No behaviour change.

### Fixed — a channel's turn keeps its message ids and speaker (2026-12-14)

`readTurnOrigin` now keeps the `channelChatId`, `messageId`, `replyToMessageId` and `speaker` a
channel plugin states on a turn it drives through `CoreApi.handleTurnStream` (#2897). The ids pass
only as non-empty strings of at most 512 characters and stay verbatim; a speaker passes only with a
bounded `kind`, `id` and optional `displayName`. A bad field is dropped on its own, as a bad
`principal` or `chatType` already was. Before, these fields reached the turn only through the
`chatAgent@1` facade, so an upload sent in reply to a plugin's message was not bound to it on the
main channel path (#2900), and moderators and reply-bound tools did not see the reply id. CHN-10
and CHN-21 state the new behaviour.

### Fixed — the compose docs no longer recommend `TRUSTED_PROXY_ADDRESSES` values that miss the Docker bridge (2026-12-14)

The comment in `docker-compose.yaml` told an operator with a TLS proxy on the same host to set `TRUSTED_PROXY_ADDRESSES=loopback`, and `kernel/.env.example` offered a compose network block (`172.18.0.0/16`) for a proxy without a fixed address. The same compose file already says that requests from the host reach the kernel container from a Docker bridge address, never from `127.0.0.0/8`: with `loopback` the host proxy stays untrusted and the auth cookies get no `Secure`, and a compose network block contains the bridge gateway, so every client on the host counts as the proxy and the check in `.env.example` fails (#3007). The compose comment, `.env.example` and the compose paragraph in `docs/upgrading.md` now say that `loopback` does not match a proxy on the Docker host, point to `PUBLIC_SCHEME=https` or to a proxy inside the compose network with a fixed address, and warn about the network block. The "Accepted" list of rule AUT-40 names the same residual risk. Text only: no code, default or validation changed, and the Docker behaviour was taken from the issue and the existing compose comment, not re-measured for this change.

### Fixed — a refused `TRUSTED_PROXY_ADDRESSES` value names its reason at boot (2026-12-14)

The kernel refused a `/0` block, a hop count, more than 16 entries and a malformed entry in
`TRUSTED_PROXY_ADDRESSES`, but the boot error showed one fixed text for all four ("must be
empty/none, or up to 16 comma-separated IPs, IP/bits blocks …"). For `10.0.0.0/0` that text
describes the value as allowed, so an administrator could not tell what was wrong (#2969). The
parser already had a reason for each case; the config schema dropped it. The schema now reports
the parser's reason, as AUT-40 requires, for example
`TRUSTED_PROXY_ADDRESSES: TRUSTED_PROXY_ADDRESSES refuses a /0 block (got "0.0.0.0/0"). A zero-length prefix matches every address, …`.
Which values are accepted and refused is unchanged. `isTrustedProxyList` is replaced by
`trustedProxyListProblem` (`kernel/src/http/requestTrust.ts`), which returns the reason.

### Fixed — getting started names all three host ports (2026-12-14)

The troubleshooting entry "Port already in use" in `docs/getting-started.md`
named only `3333` and "the Postgres port". The default `docker-compose.yaml`
also publishes `8080` for the kernel API, a port local dev servers often
hold. The entry now lists `3333` (admin UI), `8080` (kernel API) and `5432`
(Postgres). Closes #2965.

### Fixed — templates with value slots are refused until value slots exist (2026-12-14)

Template value slots (CON-37, ADR 0416) exist only as declaration types: nothing substitutes a `slot:value:<key>` token
yet, so a manifest that used one would have instantiated a workflow with the raw token in it (#2892).
`checkTemplateManifest` now refuses a manifest that declares `slots.values` or names a `slot:value:` token anywhere in
its graph, with the new validation code `template_value_slots_unsupported`. Plugin template registration, the template
routes and store and the bundled catalogs all run that check. No bundled template uses value slots. Building the feature
stays backlog.

### Fixed — stale comments and docs that described old behaviour (2026-12-14)

Comments and docs now say what the code does. The preview chat and the handoff doc name
`CapturedTurnContext.refused` instead of the gone `CliChatAgent.refusedByPolicy`; the field
review page is `/privacy/fields`; security architecture §6c lists the subscription-CLI loopback
once (under the CLI turn's handle) and its residuals name only the bypassed tool's returned error
and `captureRawToolResult`. `IDARIA_INJECTIVE_SCOPE_KEYS` is documented in `kernel/.env.example`
and handoff §10 (no new variable, no default change). The plugin migration lock comment no longer
claims the core migrators use a session lock, and `kernel/migrations/README.md` lists the graph
and memory series and warns that `src/services/graph/migrations` is read by no runner. The workflow builder's prompt lets an agent step's output cross into a follow-up (it carries the run's labels; only
null, a boolean, a finite number or a string of at most 1,000 characters crosses), and `passPathRefusal` says its agent-output refusal applies to legacy runs only (it refuses transcript paths for every run). Spec 005 FR-008 and
FR-009 note what is met and the declared-zone rule. The `scopedCoreApi` header includes turn
handling, the diagram and document routers name the route-prefixed signature, the `x-user-id`
identity comments are gone, and the workforce plan comment no longer mentions limits. PLG-78
states the real audit row shapes and PLG-40 names migration 0154. The builder prompt change can change the workflows the model writes; no runtime enforcement changes.

### Docs — `/setup` answers 403 without the token on an instance that is already set up (2026-12-14)

`POST /api/v1/auth/setup` checks the setup token before the setup state, and the
running process keeps the token it read at boot: a generated one until the
restart after the first admin was created (only the stored row is deleted), a
configured `ADMIN_SETUP_TOKEN` on every boot. In that time a request without
the valid token gets 403 `auth.setup_token_invalid` instead of 410
`auth.setup_locked`, and `GET /api/v1/auth/providers` reports
`setup_token_required: true` next to `setup_required: false`. The docs and the
comment on `AuthDeps.setupToken` described the token as gone once the first
admin exists (#2972). Behaviour is unchanged: AUT-36, `docs/upgrading.md`,
`docs/security-architecture.md` and the handoff doc now describe it, and a test
in `test/auth/setupRoute.test.ts` pins it. A script that wants to know whether
setup is done sends the token and reads the code of the 410
(`auth.setup_locked`); `setup_required: false` only says that the wizard is not
available.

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

### Fixed — MCP timeout values warn, transcription cap has a real timer (2026-12-14)

An invalid `IDARIA_MCP_CALL_TIMEOUT_MS` or `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` (not a number, negative or `0`) still
falls back to its default, but now logs a warning that names the variable and the value, once per value, like the
dispatch timeout (#2827, TRN-19). The per-call cap of a transcription stream is now enforced by a wall-clock timer: a
provider that goes silent, or a consumer still busy with a piece, no longer keeps the session past the cap: the timer
aborts the provider's `opts.signal` (linked to the caller's), stops its stream and bills the cap's minutes once, instead
of the cap being checked only when the next piece arrives. A consumer that stops early ends the provider stream, and
caps above Node's timer limit no longer fire at once (#2836, MOD-22). No environment variable changes.

### Memory purge and bulk promotion: two missing guards (#2873, #2874)

The purge preview never warned `sessions_not_revoked`: the kernel always wires the session revoker, which returns 0 while its late-bound user store is unset. A new `sessionsRevocable` signal (wired to that store) now makes the preview warn in that state (MEM-26). `POST /api/v1/admin/bulk-promote/unretire` now reads the stored retirement reason and lifts only `memory_deleted` and `discretion`; `hygiene`, a missing or any other reason answers `409 bulk.unretire_reason_not_liftable` (new `UnretireOutcome` value `reason_not_liftable` in the plugin API). The check and the removal are one conditional update on the marker that was read, so a `hygiene` retirement a promotion run writes in between stays. Before, only the UI limited the button (MEM-27, ADR 0263).

### Fixed — profile snapshots of a Builder draft are the draft owner's (2026-12-14)

The profile snapshot routes resolve a Builder draft by id without its owner, so any administrator could snapshot,
list, read and download another administrator's draft (spec, slot code, built plugin ZIP) through
`/api/v1/profiles/<draftId>/snapshot[s]`; only rollback checked the owner (#2819, BLD-25). The agent.md, knowledge
and diff routes had the same gap. Every `/api/v1/profiles/:id` route now checks the owner once, before the route runs,
and answers another administrator's draft with the 404 an unknown id gets on that route (`profile_snapshot.not_found`,
`profile_storage.not_found`, `profiles.not_found`). The check also covers soft-deleted drafts, whose snapshots outlive
the deletion. Bootstrap profiles (`production`, …) are unchanged.
A draft removed from the store (deleted permanently, or purged after its grace period) leaves its snapshots without an
owner; that residual is accepted and recorded in ADR 0058, which is restored as a current record.

### Privacy shield: routine-list card and field-exempt copy on every seam (#2859, #2860, #2857)

With a privacy shield installed, `manage_routine list` produced no routine-list smart card: the agent runtime parsed the card from the model-facing tool result, and the field-exempt model copy (ADR 0241) withholds `_pendingRoutineList`. The dispatch now captures the card from the raw result on both tool loops (buffered and streamed), and the model copy still never carries it. The card is kept in the producing turn's own loop state instead of on the agent runtime instance, so a turn that fails or ends on a choice or input card cannot hand it to a later turn, and it is withheld when the turn completes in a room where someone may not know personal fields (it shows routine prompts in clear; checked at release, so a reader who joins mid-turn is covered). `ToolDispatchService` (loopback MCP for the subscription CLI) now re-masks echoed prompt values in a field-exempt copy like the agent runtime and `LocalHelper`. A new test pins how a subscription-CLI turn's row is stamped: protected with the masked view under its own handle and wire view unless a tool bypassed the shield, `unprotected` otherwise (PRV-13). PRV-21 and PRV-13 no longer carry a known deviation.

### Fixed — plugin refusals answer with the right code (2026-12-14)

Four plugin-platform answers now say what happened. A profile-bundle import whose vendored
plugin the ingest refuses answers that refusal's own 409/413/422 with `code`, `message`,
`params` and `details`, like every other ingest door, plus `bundle_pin` naming the refused plugin, instead of 502
`bundle.vendored_install_failed`; the bundle's version pin still counts as `allowDowngrade`
(PLG-20, #2790). `adminDirectSend` answers `unavailable` instead of `not_granted` when the
kernel runs without Postgres (PLG-84, #2804). An install whose activation failed while only MCP
tool grants are missing is `installed_activation_failed`, not `installed_missing_permissions`,
because granting the tools would not bring the plugin up (PLG-89, #2808). A person purge whose
plugin layer hits a deadlock Postgres broke (SQLSTATE 40P01) answers `409 plugin_data_busy`
instead of 500, like a lock timeout (PLG-113, #2812).

### Area spec plugin-platform back under its word budget

#3044 grew rule PLG-11 in `docs/areas/plugin-platform.md` to 4,038 words, over the 4,000-word budget that `kernel/test/adrIndexGuard.test.ts` enforces, so the guard failed on `main` and in every pull request. The rule now says the same in fewer words: `ctx.llm` on a non-default provider comes from the kernel's provider pool, never the plugin's vault; no pool provider and `claude-cli` fail with `LlmServiceUnavailableError`; a descriptor cannot override the resolved model or clamped token cap.

### Fixed — plugin `ctx.llm` uses the kernel's provider credentials (2026-12-14)

When a non-model plugin's `ctx.llm` ran on a provider other than the Anthropic default (pinned per
plugin or set globally), it read that provider's API key from the plugin's own vault scope, against
ADR 0017 and ADR 0215. It now gets the provider from the kernel's provider pool
(`llmProviderPool`), which reads the kernel credential scope that the LLM access page writes and
picks up key rotations; keyless providers and OAuth logins work as they do for the agent runtime. A
key that exists only in a plugin's own scope is no longer used: such a call fails with
`LlmServiceUnavailableError` until the administrator enters the key under LLM access. The
subscription CLI (`claude-cli`) is refused as a `ctx.llm` backend, because it does not apply the
token cap. A provider descriptor's `extraBody` no longer overrides `model`, `messages` or the
output-token cap of a request in the OpenAI-compatible adapter, so the model the accessor resolved
and the cap it clamped are the ones sent (PLG-11, MOD-1, #2787). The Anthropic default still goes through the shared `llm` service. No
environment variable or migration changes.

### Changed — boilerplate package contract matches the kernel (2026-12-14)

The capability plugin guide (`kernel/assets/boilerplate/integration/CLAUDE.md`) had fallen behind
the kernel. Its point 8 claimed that unions, intersections, records and tuples fall back to `{}`.
It now has a conversion table that shows what `z.toJSONSchema` makes of each Zod type. The
`verifyConnection` example now builds without `@idaria/plugin-api`, which point 1 forbids: it
declares the verdict type and the HTTP rule of `classifyHttpAuthFailure` locally. The `types.ts`
of both boilerplates no longer suggests a peer import of `@idaria/plugin-api`. Both guides now
state the input rule of `adminDirectSend@1`: neither the recipient nor the text may come from a
model or an agent step (PLG-85, #2807). `npm run check:integration-md` now runs in the kernel CI
job (PLG-38, PLG-39, #2794).

### Fixed — plugin-facing doc comments state the current rules (2026-12-14)

The doc comments plugins compile against now say what the kernel does. `ctx.adminSession` no longer
claims that the kernel puts no auth around a plugin router. A `session` route is gated by the
kernel, and `adminSession` is for administrator-only parts of `public` or `custom` routes (PLG-45,
#2799). `turnContext@1.isUnattended()` now says it reads only the kernel's record and can be `true`
outside a turn and in workflow steps (PLG-64, #2801). `@idaria/channel-sdk` 0.5.1 marks
`CoreApi.registerRoute` and `registerRouter` `@deprecated`, and they are removed in 1.0.0 (PLG-48,
#2797), and `@idaria/plugin-api` 2.0.1 carries the two doc fixes. The `ownerId` doc of the model call meter now names the channel plugin as the owner of
inbound processing (#2786). No behaviour changes.

### PII sidecar: fixed label set enforced, FP32 model default (#2853)

The `pii-detector` sidecar accepted any non-empty `labels` a caller sent, which contradicted its own calibrated, fixed label set (open labels are the false-positive cascade class). `POST /detect` now accepts only a subset of `DETECTOR_LABELS` (default `person,address`) and answers 400 otherwise; the kernel always sends `person,address`, so a `DETECTOR_LABELS` that lacks either now stops the sidecar at startup (exit 4) instead of passing `/health` and refusing every kernel request. `ONNX_MODEL_FILE` now defaults to `onnx/model.onnx` (FP32) in `server.py` and the README, matching the image; the old default `onnx/model_quantized.onnx` scores noise on CPUs without VNNI. PRV-8 no longer carries a known deviation.

### Docs — prompt masking names its locale gate, the update setup keeps active overlays (2026-12-14)

The PII detector row in `docs/getting-started.md` told administrators to switch on `mask_user_prompt` without the prerequisite from PRV-8: a locale may enable it only after a green run of the committed harness on `c0+c1`. The row now says so. The first-time setup command for one-click updates in `docs/upgrading.md` listed only the base and update files, so on a stack with, for example, the storage overlay it recreated the middleware without that overlay's settings; the command now tells the operator to add every overlay already in use. Follow-up to #3060; no behaviour changes.

### Flaky test: the `ollama-init` stub lost its probe count under load

`test/composeEmbeddingsOverlay.test.ts` › "fails with a clear message and no pull when the server never answers" failed in CI with exit status 0 instead of 1. The stub `ollama` kept its probe count by rewriting a file. That test runs with a 50 ms probe deadline, and on a busy runner the deadline killed the stub between truncating the file and writing the new number. The next probe read an empty count, its numeric comparison errored, and the stub fell through to `exit 0`, so the script saw a server that answers and pulled. The stub now appends one line per probe and counts lines, so a kill at any point leaves a valid count. Test only; the compose overlay is unchanged.

### Fixed — `ollama-init` waits for the Ollama server with a probe the image has (2026-12-14)

The embeddings overlay (`docker-compose.embeddings.yaml`) waited for the Ollama server with
`wget`, which the `ollama/ollama` image does not ship according to #2968. The "not found" was
discarded, so the loop never saw the server as ready: every start slept the full 30 seconds,
and the pull then ran whether or not the server was up. On a host where Ollama needed longer,
the pull failed and `middleware`, which waits for `ollama-init`, did not start.

The loop now probes with the image's own CLI (`ollama list` against `http://ollama:11434`)
and pulls as soon as the server answers. If the server has not answered after 40 probes
(about 120 seconds instead of 30), `ollama-init` prints
`ollama did not answer at http://ollama:11434 within 120 s, not pulling` together with the
CLI's last error and exits 1, instead of running into a failed pull. Each probe has a
deadline of 3 seconds, set in plain `sh` (the script starts the probe in the background and
ends it from a timer, so it needs no `timeout` command): a server that takes the connection
and never answers counts as a failed probe instead of holding the step forever. The timer is
also the pause before the next probe, so the 40 probes take 120 seconds at most. An operator notices a
faster first start, and a readable reason in `docker compose logs ollama-init` when Ollama
stays down. `kernel/test/composeEmbeddingsOverlay.test.ts` runs the script against a stub
CLI. The `ollama` service still has no healthcheck. No new setting.

### Fixed — Ollama embeddings measure the width of an unknown model (2026-12-14)

`@idaria/embeddings` published an Ollama model it does not know (not `nomic-embed-text`, `mxbai-embed-large`,
`bge-m3`, `all-minilm`) without `modelId` and `dimensions` when `embedding_dimensions` was not set, so the
knowledge-graph dimension gate could not protect the corpus (#2834, MOD-14). Activation now sends one probe embedding
and publishes the width it measured. The probe is a model call outside a turn, so it runs as a maintenance run
(`maintenanceRun@1`, run `embedding_width_probe`, embed only) through the model gateway; the kernel publishes that
service after the boot activation, so at boot no probe is sent and the old behaviour applies until the plugin is
activated again (for example after a provider or setting change). A failed probe (sidecar down, model not pulled)
also keeps the old behaviour and logs it; a configured `embedding_dimensions` still wins and no probe is sent.
The probe gives up after 5 seconds (or `ollama_timeout_ms` when that is shorter), so activation still publishes the
fallback within the 10 seconds the kernel gives a plugin's activation.

### Fixed — four static public paths no longer exempt their subpaths from the session gate (2026-12-14)

Four entries of the static public path list (`kernel/src/auth/publicPaths.ts`) ended in `(?:\/|$|\?)`: the install OAuth callback (`/api/v1/install/oauth/callback`), the Bot Framework webhook (`/api/messages`), the MCP OAuth callback (`/api/v1/operator/mcp-oauth/callback`) and the public chat ingress (`/api/public/v1/chat`). That tail matches the route and every path below it, so a request such as `/api/public/v1/chat/x` passed `requireAuth` without a session and only failed in routing with a 404. Nothing was served there, but a route mounted below one of the four later would have been reachable without a session, against the rule in the auth spec that a public path entry is the narrowest one for its route (#3001).

Each of the four serves one route (`GET` callback, `POST /messages` of channel-teams, `POST /chat` of channel-api), so they are now built with `pathPrefixPattern` like the CIMD document and the public MCP endpoint: the path, one optional trailing slash (Express serves both spellings with the same handler) and a query string. A subpath without a session now gets `401 auth.missing` from the gate instead of a 404 from routing. `test/auth/staticPublicPathsClosedSet.test.ts` checks for every single-route entry that the subpaths are refused. No configuration change; the four routes themselves answer as before.

### Fixed — model contract: gate refusals, contract version 2.0.0, same-provider fallback (2026-12-14)

**Breaking for provider plugins:** `LLM_PROVIDER_API_VERSION` is now `2.0.0`. The rename of the exported `ModelRole`
members in #2978 (`'orchestrator'` → `'agent'`, `'subagent'` → `'helper'`, `'verifier'` → `'factCheck'`, no alias) is a
breaking change to an exported type, which the contract rule answers with a major bump (#2830). The security screener
no longer reports a turn `unscreenable` and lets it proceed when its model call was refused by the model-call gate
(not covered, refused, kill switch, no scope); it rethrows the refusal and the turn fails (#2829). The agent runtime's
same-provider fallback, streamed and buffered, now hops only on `model_not_found`, `rate_limit` and `overloaded`, not on
`auth` or `unreachable`, which would fail the second model on the same provider just the same (#2831). MOD-2 and MOD-6
state the new behaviour.

The package `@idaria/llm-provider-api` goes from `0.2.0` to `0.3.0` (its sources changed, ADR 0405; a breaking change
under `0.x`).

### Fixed — MCP: Builder pool closed on shutdown, guard fails closed, spawn rechecks env keys (2026-12-14)

The kernel shutdown now also closes the admin router's own MCP pool (Discover, test call, Re-scan), so its stdio
children no longer outlive the kernel (#2903, MCP-3). When the MCP dispatch guard (scan verdicts, `plugin_only` reach)
throws, the call is refused with a fixed sentence and a log line instead of going through (#2911, MCP-46). At spawn, a
stored stdio config key with a value that is neither a variable name of the save pattern nor a `{placeholder}` of the
command line is refused, and the server list names it in `refusedEnvKeys` (#2906, MCP-21). Placeholder keys are still
passed to the child as before. Only rows saved before the save check can hold such a key; such a server stops starting
until the administrator removes the field.

### Fixed — public-path cap refused at ingest, rate limit always shown (2026-12-14)

A plugin package that declares more than 16 `permissions.public_paths` is now refused at ingest
with `422 package.public_paths_too_many` (params `count`, `max`), and the refusal is logged. Before,
the manifest loader quietly kept the first 16. A manifest that reaches the catalog some other way
still keeps the first 16, and the loader now logs the entries it drops (PLG-46, #2796). The manifest
summary now always carries the effective `ctx.http` budget as
`permissions_summary.network_rate_limit_per_minute`, including the default of 60, which used to be
missing (PLG-51, #2798). In the Operator UI, the plugin sidebar now shows the budget row for every
plugin.

### Fixed — a new sign-in account needs an address with a real domain (2026-12-14)

The kernel accepted an address with a dotless domain (`user@intranet`, `admin@localhost`) for a new sign-in account,
while the admin UI's "Add user" dialog refused it (byte5ai/idaria-admin#105). The owner decided that the kernel is the
side that changes. The three places that create an account now use `isValidNewLoginEmail`: the domain needs at least
two dot-separated labels of letters, digits and hyphens (1 to 63 characters, no hyphen at an edge, internationalised
domains included), and the last label has at least two characters and is not a number. A bare IP address and an IP
literal (`user@[10.0.0.1]`) are refused too.

What an operator notices: `POST /api/v1/admin/users` answers `400 admin_users.invalid_email` and the setup wizard
`400 auth.setup_invalid_email` for such an address (both codes existed), and an `ADMIN_BOOTSTRAP_EMAIL` with such an
address on an empty database seeds no administrator: the boot logs that the value is not a valid email and leaves the
setup wizard open, as it already did for any other invalid address.

Existing accounts are untouched and there is no migration. An account that already has a dotless address keeps signing
in, keeps its graph identity and stays in the login-failure audit, because the checks that read a stored address
(`isValidLoginEmail` in the graph's `ChannelIdentity` schema and in the audit) keep the structural rule. Sign-in itself
never checked the format. Rule: AUT-25. See `docs/upgrading.md`.

### docs: lokale Stacks auf `localhost` teilen sich das Sitzungs-Cookie (#3002)

`docs/local-dev.md` sagt jetzt, dass `idaria-dev`, eine zweite Dev-Umgebung und der Produkt-Stack
trotz eigener Ports dasselbe Cookie `idaria_session` für `localhost` setzen: Browser trennen
Cookies nach Host, nicht nach Port, eine Anmeldung am einen Stack meldet den anderen ab. Abhilfe
ist ein anderer Host-Name (`127.0.0.1`) oder ein eigenes Browser-Profil; die Tabelle „Typische
Fehler“ führt den Fall, und die Zeile zum Login nach `reset` nennt den Host statt des Ports.
Kein Code geändert.

### Changed — a local account's API key no longer holds every access scope (2026-12-14)

**Owner decision on #2852 (AUT-50, ADR 0424).** A local-password account counts as an
administrator for access scopes in the browser and as originator of work it set up there
(routines; workflow steps run no scoped tool yet), as before. Its API keys no longer do: an unattended run started through
the key of a local account (a key turn, the public MCP server, a routine a key turn created)
holds only the scopes its owner is bound to, so a leaked local key cannot read every scope. A
key of an Entra account that is active and on the allow-list keeps the administrator standing.
ADR 0424 and AUT-50 now state this (the ADR text said "only in the browser"); the security
architecture notes it under access scopes. Operators whose local-account keys run scoped tools
bind the scopes to that account's `user:<e-mail>`. No configuration changes.

### Docs — the overlay lists name every compose overlay (2026-12-14)

The header of `docker-compose.yaml` listed six of the seven overlay files and left out `docker-compose.pii-detector.yaml`; the "Optional features" section of `docs/getting-started.md` showed only storage, diagrams and embeddings. An operator who followed the guide could not learn that person names are masked only with the PII detector overlay, that plugin code scanning needs the SkillSpector overlay, or that Admin → Update applies a release only with the update overlay. Both places now name all seven files with one line each; the update overlay points to `docs/upgrading.md` for its setup. No behaviour changes (#2967).

### Fixed — legacy web chats reach the only account again; unreadable chats answer 404 (2026-12-14)

Chats stored before owners existed belong to the instance's only account, but the resolver
returned that account's `users.id` while chats compare the session `sub` (its `providerUserId`),
so on a single-account instance those chats stayed hidden. The resolver now takes the user store
and returns the sole account's `providerUserId`; the test runs that wiring through a real
`UserStore` (#2845). For a chat whose stored document cannot be parsed, the access check of
turns, steering, agent commands and uploads treats it as a legacy chat, like `saveFromClient`
does: everyone but the resolved legacy owner gets `404 not_found` instead of a 500, and the
owner's `/agent` command returns its confirmation. The owner's own chat turn can still fail
until the web client's next PUT rewrites the document (#2875). No configuration changes.

### Fixed — the in-app issue reporter redacts the note, title and body (2026-12-14)

The issue reporter under `/api/v1/issues` ran its credential and PII redaction only on the diagnostics excerpt; the
administrator's note went to the model as typed, and the title and body were filed into the public repository with
only mention, reference and HTML defanging (#2816, BLD-15). `POST /preview` now redacts the note before the model sees
it, and `POST /create` runs the title and body through the same redaction (`sanitizeIssueTitle`/`sanitizeIssueBody`:
API keys, tokens, `key=`/`password=` values, e-mail addresses, IBANs, internal URLs, home paths) before defanging.

### Changed — the published kernel image no longer bundles the Claude CLI (2026-12-14)

**Behaviour change for subscription agents.** `publish-images` and the pull-request image check
now build `idaria-middleware` with `INSTALL_SUBSCRIPTION_CLIS=false` (the Dockerfile default), so
no released image redistributes the proprietary Claude CLI (#2944, MOD-12). After the update, an
agent on the Claude subscription (`claude-cli`) answers again once an administrator installs the
CLI under System → LLM access in the admin UI, which puts it into `CLI_TOOLS_DIR` on the persisted
volume, or runs a derived image built with `--build-arg INSTALL_SUBSCRIPTION_CLIS=true`; both are
in `docs/deployment.md`, and `docs/upgrading.md` has the upgrade note. Sign-ins live in
`/data/claude-cli` and survive. The Dockerfile comment no longer claims a compose file enables the
switch. API-key agents are not affected; no new environment variable.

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

### Graph: tail-only turns anchor no entities; decay score uncapped (#2876, #2868)

`TurnIngest.tailOnly` is now a MUST in the plugin API: a backend that ignored it would turn a turn kept out of memory into knowledge. The Neon and in-memory graph backends now anchor none of a tail-only ingest's `entityRefs` themselves, so the guarantee no longer rests on every kernel writer passing an empty list (MEM-38). The decay sweep drops the `LEAST(1.0, …)` cap on `decay_score` (owner decision): an accessed turn now scores above a fresh, never-read one, so the quota sweep's `type_weight × decay_score` eviction order keeps revisited turns longer, which is why the access bonus exists (MEM-12). Existing rows pick up the new score on the next hourly sweep; no migration.

### Context memory: `enforce` context turns no longer read chat transcripts (#2867)

In the default context memory mode `enforce`, a context turn held `ro:core`, which includes the shared transcript trees (`/memories/sessions`, `/memories/chat-sessions`). Every transcript lands in one flat tree keyed by chat, not by context, so a Telegram turn could read a Teams chat word for word through the `memory` tool. Per the owner decision of 2026-12-14, `enforce` context turns now get `ro:core-notes` like `enforce-strict` and `members`: the shared notes stay readable, the transcripts do not. `enforce` still reads the agent tier read-only; the turn's own chat still reaches the model through the session tail and recall. Context-free turns and `off` agents are unchanged. MEM-10 and ADR 0116 are updated.

### Fixed — an empty numeric config variable means the default, not 0 (2026-12-14)

A line such as `AUTH_SESSION_MAX_LIFETIME_HOURS=` in `kernel/.env` was read as 0, because the
config schema coerces numbers and an empty string coerces to 0. For a setting with a lower
bound the kernel then stopped at boot with `Too small: expected number to be >=4`, a message
about a value nobody had set. For a setting where 0 is allowed it took 0 without a word:
`AGENT_TURN_MAX_PER_MINUTE=` removed the per-agent turn ceiling instead of keeping 60. Empty
optional string settings already counted as unset, and one numeric setting
(`WS_SESSION_FRAME_RECHECK_MS`) did too.

Every numeric field of the config schema (77) now treats an empty or blank value as unset and
uses its default. One helper wraps the whole schema, so a field added later is covered as
well. An explicit `0` still means 0 where the field allows it, and a non-numeric or
out-of-range value still stops the boot. Rule DEP-18 in `docs/areas/deployment.md`, test
`test/configEmptyNumericEnv.test.ts` (#2970). No migration, no new setting.

#### Behaviour change: where a blank silently meant 0, write `=0` now

For twelve settings 0 is allowed and has a meaning of its own. An instance that left one of
them blank ran with that meaning and gets the default after the update. Ten of them loosen
something the blank had closed, with an effect on security, retention or cost; the last two
tighten. `docs/upgrading.md` has the same table and the three effects that a later correction
does not undo (a rotated webhook secret's grace deadline, spend already caused, fact-check
values stored at first install). Settings read outside the config schema, such as
`MCP_RESCAN_INTERVAL_MS`, are unchanged.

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

`WS_SESSION_FRAME_RECHECK_MS` already took a blank as unset. `TOPIC_UPPER_THRESHOLD`,
`TOPIC_LOWER_THRESHOLD` and `GRAPH_EMBEDDING_MAX_CONCURRENT` also accept 0, but reach their
plugin through the environment seeds, which never took a blank as a value (PLG-34). No
Compose file, `render.yaml`, Fly config or `kernel/.env.example` in the repository sets a
numeric setting to a blank.

### Removed — unwired publish gateway and skill sharing code (2026-12-14)

The owner decided to remove code that was built but never wired (#2955, #2956). `@idaria/publish` no
longer has the own-origin `PublishGateway` (`createPublishGateway`) or its test. Gone with it are
the gateway's read path (`createGrantCheckedResolveTarget` in the agent runtime's
`publishAccess.ts`) with its tests. Published apps still deploy, but nothing serves them;
`publish:read:<appId>` has no effect (BLD-6, BLD-7). The
skill services `skillSharing.ts` and `skillResolver.ts` had no importer and are deleted with their
tests (BLD-14). The skill lifecycle transitions and `assignPersonalOwner` stay, because they sit on
`PgSkillOwnershipLifecycleStore`, which the promotion route imports, and the promotion tests use
them to set a skill up. No route, environment variable or migration changes.

### Fixed — `/api/auth/*` no longer skips the session gate (2026-12-14)

`STATIC_PUBLIC_PATHS` listed `/api/auth` as a public prefix although the kernel mounts no router under it
(sign-in lives at `/api/v1/auth`). Nothing was reachable through the entry, but a channel route registered
under `/api/auth` would have answered requests without a session, because the channel route registry serves
a route anonymously when its path matches the list. The entry is removed (#3000): a request to
`/api/auth/...` without a session now answers `401 auth.missing` instead of `404 not_found`, the same as any
other `/api` path off the list. `/api/auth` stays a kernel-reserved root that a plugin cannot claim as a
public path (PLG-46). AUT-49 in `docs/areas/auth-access.md` no longer names the prefix, and
`staticPublicPathsClosedSet.test.ts` pins the 401.

### Profile drift stored as drift; reload-bus LISTEN takes the SCRAM rule (#2870, #2943)

The drift worker stored the health fraction in `profile_health_score.drift_score` (1.0 = no drift) while `createSnapshot` writes 0 for an identical state, so the admin snapshot page showed "drift 1.00" for an undrifted profile. The worker now stores `1 − health`; `GET /api/v1/profiles/health` and the history fallback convert it back, so the API keeps reporting the 0–100 health score. The list and the history both prefer the worker's `score` payload and fall back to `1 − drift_score` only without it, so rows written before this change still read right and nothing needs a migration. The cron comments and MEM-17 now say 03:00 process-local time (UTC in the shipped images). With `IDARIA_DB_REQUIRE_SCRAM=1`, the chat-messages reload bus' own LISTEN connection used pg's stock client and escaped the SCRAM-only rule; the kernel now injects a `ScramOnlyClient` factory (`ReloadBusOptions.createListenClient`), so it refuses a non-SCRAM server like every other kernel connection (MEM-41); the bus starts its periodic reconcile before the LISTEN connect, so a refused connect still leaves the reconcile running. Two stale "set by the desktop shell" comments are corrected.

### Fixed — deploy and CI drift: entrypoint, release comments, merge-queue wording (2026-12-14)

`docker-entrypoint.sh` no longer creates `/data/memory`; memory is Postgres- or RAM-backed and
the Dockerfile already said there is none (DEP-11). Stale comments follow the code: the version
stamp is baked into the image and not mirrored by compose, `auto-release` builds the versioned
images and `floating` moves `:latest`, the empty-stamp banner recommends a release tag instead of
`sha-<8>`, and the admin-UI checkout action names its real users (`publish-images` and the
`ci.yml` pin job, CIP-10). `main` has no merge queue (ADR 0437), so the merge-queue comments in
`ci.yml`, `ci-scope.mjs` and its test now call the `merge_group` handling the dormant safety net
CIP-12 keeps; the trigger and its tests stay. CIP-12, CIP-14 and `AGENTS.md` name the ruleset
"Main", its name on GitHub. No behaviour change in CI.

### Fixed — a pending discussion floor is the discussion's own, and every start checks bot presence (2026-12-14)

A `say` step accepted a `pending` ephemeral attachment from any persisted workflow's run, so a run could speak into a
chat whose floor a discussion had just claimed but not yet attached (#2880). The discussion start now binds the claimed
row to its own workflow after creating the workflow and before starting its run, and the say service refuses every
`pending` row with `said: false` and reason `foreign_pending` (CON-8); a cast that names the right agents is no proof of
being the claiming run. A bind that does not take refuses the start, and a run that fails to start releases the row; a
failed start gives back only the chat reservation it took itself, so a start that loses the bind to a concurrent one
cannot free the chat under the discussion that won. A second start no longer replaces the reservation of a start still
in flight; it is refused, and only a discussion reservation older than 2 minutes counts as stale. The administrator route
`POST /api/v1/admin/conductors/discussions` also skipped the bot-presence check that the chat start made, so a
discussion could start with a participant whose bot was not in the chat and whose turns were then dropped (#2881). The
presence check now lives in the discussion service and compares each participant's speaking identity (its own bot, or
the configured default bot when the chat's binding resolves it to that agent) with the bots present in the chat, so both start paths refuse up
front with `400 conductor.discussion_agent_not_present`; a failed presence lookup refuses too (CON-9).

### Changed — agent egress of a workflow step is enforced by default (2026-12-14)

**Behaviour change.** `CONDUCTOR_AGENT_EGRESS_MODE` now defaults to `enforce` (#2889). An agent step whose run carries
labels the step agent's grants do not cover (or a classification label, or an unreadable set) no longer runs: it fails
`discretion_refused` and takes its fallback; a step without a fallback ends the run as `failed`, and so does the third
refusal of the same step when its fallback leads back to it. Until now the default was `audit`, which recorded the would-be refusal with
the marker `mode:audit_only` in `discretion_flow_audit` and ran the step anyway; that phase was meant to last one
release and has run since v0.312.0. Before updating, check the `mode:audit_only` rows of your instance; set
`CONDUCTOR_AGENT_EGRESS_MODE=audit` to keep the old behaviour while you fix grants. An environment copied from the
earlier `kernel/.env.example` carries an explicit `CONDUCTOR_AGENT_EGRESS_MODE=audit` line: remove it, or the new
default does not apply. A failed read of an agent's MCP tool grants now withholds only its MCP servers; its enabled plugins and base modules
still count as granted, where before the whole grant set came back empty. The agent egress also writes an audit
row for an allowed flow that crosses a context now, like the people and integration egresses (#2890, CON-32). CON-30 now
states that a plugin or MCP action result must carry its `access_scope` label before scoped tools open in workflow
steps; a guard test fails if `scopedToolsInWorkflows` is wired without it (#2888).

### Changed — area specs drop 59 accepted "Known deviation" links (2026-12-14)

The owner accepted the current behaviour behind 59 deviation issues (the code is equal to or stricter
than the old record), so their "Known deviation" links leave the area specs and the rules state the
behaviour as it is: DEP-4 names the optional `v` and the prerelease suffix, DEP-6 says there is no
path to a major, AGT-85 names both broad-reach audit actions, PLG-106 lists the extra errors that
fall back to the row estimate, MEM-13 calls the in-memory graph a dev/test backend, and FAC-20 notes
that readiness and roster checks send nothing. ADR 0424 names event firings among the runs without
an originator, and ADR 0083's lint rule covers production sources only. The stale links for the
already closed #2843 (AUT-36) and #2951 (CIP-7) go too. Code comments follow: the preview runtime
captures plugin routes for the smoke run, the dry-run resume comment cites CON-11, the kept object
key prefixes cite PLG-101, and the UI-preferences comments no longer name the retired Lume design.
PRV-18 (#2858), PRV-31 (#2865) and PLG-60 (#2800) keep their links: review found a helper
seam, a CLI history replay and a shadowed constant where the gap is still open, now named in the rule. `docs/design.md`
describes the admin UI's current design. No behaviour changes.

### Changed — the Claude CLI profile is always isolated (2026-12-14)

**Breaking for `IDARIA_CLI_PROFILE=inherit`.** Every Claude CLI spawn now runs in the isolated profile (`HOME` and
`CLAUDE_CONFIG_DIR` = a directory holding only the subscription login), so no `~/.claude/CLAUDE.md` of the host can
reach the model (#2835, MOD-18). The mode `auto` no longer falls back to the inherited home when the login sits in the
macOS keychain; there the administrator signs in once more in Settings, and the boot log says so. The value `inherit`
was removed and refuses the boot by name (`inherit was removed (#2835)`) instead of being ignored; `auto` (default) and
`isolated` still parse and mean the same. If the boot cannot prepare the profile, every CLI spawn is now refused
(`CliProfileUnavailableError`) instead of running in the host's environment, and so are the subscription login and
logout in Settings. Server images set `CLAUDE_CONFIG_DIR` and are unaffected. `kernel/.env.example`,
the handoff doc §10 and `docs/upgrading.md` describe the change. The exported type `CliProfileMode` of
`@idaria/orchestrator` and the `mode` input of `decideCliProfile` are gone.

### Fixed — a shared-bot direct message drops a card (2026-12-14)

The targeted send through a channel's shared bot now drops a `card` from the message before the
channel provider sees it, as the own-bot direct send already did (#2895): cards go to chats only,
and an untyped caller could otherwise hand an unvalidated card to the channel. CHN-19 now states
which code a throwing provider gets: the contract's own closed-set code where it has one
(`graph_error`, `source_error`, `outcome_unknown` for an admin direct send) and `channel_error`
otherwise, and that the people directory refuses any code outside its contract (#2899).

### Fixed — Builder preview status, force-shielded Builder turns, and install without review (2026-12-14)

The preview chat stream wrote its own `build_status: building` before every turn, also on a warm cache where nothing
was built, and its pipeline `failed` frame left out `buildN`; a preview pipeline that threw something other than a
pipeline error reported `reason: 'build_error'`, outside the stable set (#2818, BLD-23). The stream now says `building`
only when `warmPreview()` starts a build, the `failed` frame carries `buildN` (a tsc failure's pipeline error now names
its build), and the reason is `preview_failed`. A Builder agent turn on the API-key path ran under
`IDARIA_PRIVACY_FORCE_SHIELDED`, which only the preview chat and the CLI path refused (#2821, BLD-27): the turn is now
refused before anything is stored, on both paths, with `builder.privacy_shield_required`. `POST
/api/v1/builder/drafts/:id/install` accepted an install without a publish review and then published unbound to what the
administrator had seen (#2822, BLD-28): the review is now required (`400 builder.install_review_required`). The
Operator UI already sends it on every publish.

### Fixed — an agent's wake_every cron uses the shared cron check (2026-12-14)

An agent's `wake_every` trigger checked its cron with the older `isValidCron`, whose `parseInt` reading let `?`, `5L`,
`1#2` and nicknames such as `@daily` through, so a trigger could store a pattern that runs differently from what it
says (#2775, AGT-37). The trigger policy now uses `checkCronSchedule` like routines and Conductor schedules, in the
trigger's zone (UTC without one): `too_frequent` answers `interval_too_short`, every other refusal `invalid` with the
check's message. Triggers already stored are not re-checked.

### Fixed — saving a user without a change is no longer an update (2026-12-14)

`PATCH /api/v1/admin/users/<id>` recorded `user.update` in `admin_audit` for every accepted
request, also for `{}` and for the admin UI's Save, which always sends `display_name` and
`status`. The row then showed the same account before and after, apart from `updated_at`,
which a trigger moves on every UPDATE, and suggested an edit that never happened. Such a
request also ran the follow-ups of a status change although the status stayed: saving an
already disabled account moved its session version and announced its sessions as ended,
saving an already active one cleared its sign-in backoff, and both dropped the cached
device-cookie epoch.

The route now acts only on a field whose value differs from the stored account. When none
does, it answers 200 with the account and does nothing else: no UPDATE, no audit row, no
follow-up. A `status` the account already has is not a status change, also next to a real
rename. Every request that does change a field writes one `user.update` row as before.

What an operator notices: clicking Save on an active account no longer lifts its sign-in
backoff as a side effect. The administrator unlock is a password reset or a real re-enable
(disable, then enable), as `docs/security-architecture.md` describes it; a restart clears
the limiter too. Rule: AUT-33 in `docs/areas/auth-api.md`. Issue #3004.

### Fixed — creating a user refuses fields the route does not support (2026-12-14)

`POST /api/v1/admin/users` read `email`, `password` and `display_name` and dropped every other
body key without an error. A request with `"role":"viewer"` or `"status":"disabled"` answered `201`
and created an active administrator (#2996). The route now answers
`400 admin_users.unknown_field` and names the fields, as `PATCH /api/v1/admin/users/:id` has done
since #1314, and creates no account and no audit row. The Admin UI sends only the three supported
fields and is not affected; a script that sent extra keys now gets the 400 and has to drop them.
Rule AUT-25 in `docs/areas/auth-identity.md` states this for both routes.

### Fixed — a lost race on creating a user answers 409, not 500 (2026-12-14)

`POST /api/v1/admin/users` checks for an existing account, hashes the password and then inserts the row, as
separate steps. Two requests for the same address (also in different case) could both pass the check; the second
INSERT then hit a unique index of `users` and the request ended as `500 internal` with an unhandled error in the
log, although exactly one account was stored. The route now maps a unique violation on `users_provider_user_unique`
or `users_provider_email_unique` to `409 admin_users.email_in_use`, the answer a request for an existing address
already got, and writes no audit row for it. Any other database error still surfaces as before. Rule: AUT-25 in
`docs/areas/auth-identity.md`. Issue #2995.

### Admin UI: triage fixes for the web UI rules

The admin UI pin moves from idaria-admin `f8f9c6c1` to `35ae57d5` (idaria-admin#112 to #119 and the commits in between). The workflow designer keeps `human.notifyOnOpen` and other step keys it does not edit, the event slot is free text, the run view shows removed content and discretion labels, and the template gallery sends `reviewedVersion` and confirms URL inputs. The memory tab asks before `off` makes an agent shared, shows the switch notice and describes API-key turns as MEM-35 does. The canvas confirms channel unbinding and switching a grant off, and the broad-reach dialog names the bound entry. Plugin pages show MCP dependencies, the trust sentence, MCP grants and server source marks; an `mcp_server` setting without `catalog_id` offers every connected server. The MCP Control Center asks before a shared (`service`) sign-in changes and shows "Key inactive", `tokenInvalid` and the revocation result. Unknown plugin ids get a 404, the plugin frame's `sandbox` is pinned by a test, the Builder setup editor edits localized text, and the memory-backend page shows the pending choice. Texts now say "neutral = model default", that account deletion keeps memory and data, and that C0 detects no names. `i18n:check` compares ICU arguments and rich tags with German. The area specs lose the matching "Known deviation" links; WUI-14, WUI-31 and WUI-32 now name what is still missing (#2924, #2937, #2938). With idaria-integration-odoo#43, AUT-53 and PRV-32 lose their links too: refused and expired CRM write lines carry record and host where known, and `odoo_execute` in the accounting and CRM toolkits refuses HR models with the HR-tools pointer.

### Fixed — `GET /me` runs the allow-list gate; auth refusals carry a message (2026-12-14)

`GET /api/v1/auth/me` now decides through the same session evaluation as every other gate
(signature, allow-list for every provider but `local`, revocation), so an Entra session whose
address was taken off `ADMIN_ALLOWED_EMAILS` gets `403 auth.not_whitelisted` from the heartbeat
too instead of `200` there and `403` everywhere else (#2837). The plugin audit path
(`ctx.adminSession.recordAdminAction`) drops a session `uid` that is not a uuid, as the kernel's
own writers do, so the row is written with the e-mail actor instead of failing the INSERT
(#2840). Failed password sign-ins, `auth.unknown_provider`, `auth.setup_invalid_email` and the
`/me` refusals now answer `{ code, message }`; a failed password sign-in carries the fixed message
`sign-in failed`, never the provider's text. Rate-limited and busy sign-ins keep
`{ code, retry_after_s }` (#2841). The bare `?flag` consent on
`allow_downgrade` and `confirm_blueprint` stays as it is (AUT-34). No configuration changes.

### Fixed — `admin_audit` is append-only in the database (2026-12-14)

The administrator audit trail was append-only by convention only: no kernel code changes a
row, but nothing refused a statement that did. Auth migration **`0005_admin_audit_append_only`**
(auth series, ledger `_auth_migrations`) adds a row trigger that refuses UPDATE and DELETE and
a statement trigger that refuses TRUNCATE, modelled on the receipt-chain guards of core
migration `0064`. As there, the table owner can still disable them; this is defence in depth,
not proof. The one-time instance migration (`scripts/rebrand/instance`, ADR 0362), which
rewrites old plugin ids in `admin_audit`, disables the guard only inside its own transaction
and re-enables it before commit. The pg test that deleted its audit row on cleanup no longer
does (#2851). No configuration changes.

### Changed — owner-accepted behaviour written into specs and ADRs (2026-12-14)

The owner accepted the code over the old record for sixteen deviations, so the rules and ADRs now
state it and their "Known deviation" links go. MCP: a manual OAuth client outlives its last server
(MCP-28, security architecture; a delete action is follow-up work), a `tools/list` scope refusal is
recorded in the key's usage log only (ADR 0143), the catalog metadata check accepts the endpoint
or its origin (ADR 0418), and the admin MCP routes answer `{ error }` until one router migration
(MCP-45). Agents and plugins: the kernel's moderator descriptor stays as the fallback after
uninstall (ADR 0015, AGT-13), blueprint plugins never get the shared pool and the "until 2.0.0"
wording is gone, with PostgreSQL 16/`CREATEROLE` as a residual (ADR 0015, PLG-24), the plugin
egress guard is a policy, not a boundary, and inbound processing is charged to the channel plugin
until routed (ADR 0017, PLG-10, PLG-12), administrator-written instructions and skills are
unlabelled (ADR 0019, AGT-73), scoped turns are stored tail-only until recall reads labels
(ADR 0424, AGT-137), and person paths reach top-level trees only (ADR 0426, PLG-114). Privacy:
the per-locale gate for `mask_user_prompt` is a release rule, and the privacy shield's help text
names the validated locales de, en and it (PRV-8). Channels and UI: answer length follows
`answer_verbosity`, default `standard` (CHN-20); the login gate's icon, font and design-kit paths
are static assets (WUI-3); the per-table person-data state lives in the purge preview (WUI-19);
the canvas draws channel, trigger and routine lines and matches consultations by agent pair
(WUI-27). Review on #3032 tightened the wording: prefixed blueprint tables do move into the plugin schema, the inbound context names the channel plugin, and automatic OAuth client cleanup is best effort. No behaviour changes.

### Changed — persona skills are working modes, persona is personality (2026-12-11)

**Breaking.** The word "persona" is gone from the code (ADR 0460, ADR 0461), as a hard cut
without aliases. A skill an agent works by is a **working mode**: migration `0151` renames the
table `agent_persona_skills` to `agent_working_modes` with its indexes and constraints, the
operator routes end in `/working-modes`, the graph answers `agent.workingModeIds` and edges of
kind `working_mode`, and the archetype omission is `working_mode`. The settings that say how an
agent speaks are its **personality**: migration `0152` renames the column
`agent_identities.persona` to `personality`, and the identity route (`personality`,
`personality_baseline`), the facilitator contract (`personality.axes.*`,
`personality_axis_above_bound`, `personality_axis_below_bound`), agent templates and the
workforce plan (`personality`, `replace_personality_notes`, `personality_notes`) follow. A
plugin has no **identity**: the ingest codes are `package.identity_declared` and
`install.identity_declared`.

Every agent's system prompt changes once: the section tag is `<personality>` instead of
`<persona>`, and the kernel recompiles the stored prompts at its first start.

Old inputs are refused by name, never dropped: a manifest with `archetype.omits:
[persona_skill]` or a template key `persona` is rejected with the word to use, and a
`PUT …/identity` that still sends `persona` answers `400 identity_field_renamed` instead of
storing an identity without a personality. Audit rows written before keep their action names
(`agent.persona_skill_change`, `persona_updated`); new rows say `agent.working_mode_change`.

There is no rollback across `0151` and `0152`: an older image cannot read the renamed schema.
The Operator UI (`byte5ai/idaria-admin`), the facilitator plugin's acceptance matrix and
plugins that ship `agent_templates[].persona` have to follow; `docs/upgrading.md` lists every
route, field and export. No environment variable changes. A guard test
(`middleware/test/personaVocabularyGuard.test.ts`) keeps the word out. The schema CI's second
pass now skips `0006`, `0053`, `0059` and `0063`, which name the renamed column.

### Changed — the local embedding adapter runs on transformers.js 4 (2026-12-11)

`@huggingface/transformers` moves from 3.8.1 to 4.3.2 (replaces Dependabot PR #2398), which brings onnxruntime-node 1.21 → 1.30; `@idaria/embedding-adapter-local` now declares the peer `^4.3.2`. The pinned model (`paraphrase-multilingual-MiniLM-L12-v2`, q8, 384 dimensions) keeps its vector space: embedding 13 fixed sentences with both versions gives at least 0.9987 cosine for the same sentence, and the paraphrase, unrelated and cross-lingual pair scores move by at most 0.0016, so the 0.45 dedup threshold and stored vectors stay valid (Node 22 and Node 26 give identical vectors). onnxruntime-node stopped shipping macOS x64 binaries in 1.24, so a kernel run natively on an Intel Mac can no longer load the local adapter; the Linux images and Docker on any Mac are unaffected, and the Intel desktop installer that needed it is dropped with the desktop app (ADR 0481). transformers.js 4 also pulls in a prerelease of `onnxruntime-web` (1.31.0-dev), the browser backend the server never loads. Rule MOD-14 now names the runtime and the before/after check a future model or runtime bump needs.

### Changed — the plugin kind `system-module` is `system-function` (2026-12-11)

**Breaking.** The manifest kind for infrastructure of idaria follows the glossary word
"system function" (ADR 0459, on top of ADR 0465): `PluginKind` and `PLUGIN_KINDS` say
`system-function`, and so do the nine built-in manifests. Identifiers and files follow
(`platform/systemFunctionTools.ts`, `systemFunctionOnlyService`, `callerIsSystemFunction`),
as do the logs and refusal texts. Four codes change their value:
`install.system_function_confirmation_required`, `becomes_system_function`,
`agent_envelope.not_system_function`, `model_passthrough.not_system_function`. Hard cut, no
alias: `system-module` is one more row of the retired-kind table of ADR 0458, so a package
that still declares it is refused by name and never loads (installed: `errored` /
`kind_retired`; upload `422 package.retired_kind`; install `422 install.retired_kind`), is
listed in the store with `retired_kind: "system-module"`, and is repaired by installing a
version that declares `system-function`, without a restart. The Dev Platform and the UI
orchestrator stop at the kernel update until their current version is installed; see
`docs/upgrading.md`. No migration: the kind is not stored in the database. `@idaria/plugin-api`
changes in doc comments only. `test/systemFunctionVocabularyGuard.test.ts` keeps the old name
out of `middleware/src`, `middleware/packages` and `middleware/test`. The Operator UI
(`byte5ai/idaria-admin`), the hub and the plugin repositories follow in their own
repositories; the UI must ship in the same release.

### Changed — plugin and MCP registries are sources, the fast path is the fast lane (glossary, 2026-12-11)

**Breaking.** The code follows the glossary in two more places. What the store is fed from is
a plugin source and where MCP servers are looked up is an MCP source; "registry" and, in
places, "hub" are gone from identifiers, files, HTTP routes and fields, error codes, stored
names, environment variables and log prefixes of that meaning. The lane that answers a simple
data question without the full model loop is the fast lane; "fast path" is gone the same way.
No alias. Steps for operators, plugin authors and API clients are in `docs/upgrading.md`.

- **Migration:** core `0159_plugin_and_mcp_sources.sql` renames the table `mcp_registries` to
  `mcp_sources`, the column `mcp_servers.registry_id` to `mcp_source_id` and their constraints
  and indexes, and moves the `platform_settings` key `registry.list` to `plugin_source.list`.
  Admin audit rows keep their old action and target strings. An image rollback across `0159`
  is not possible; restore the backup instead. `scripts/migration-reapply-skips.mjs` learned
  the marker `-- renames-table: <old> <new>`, so the re-apply pass of schema CI skips `0010`,
  `0013` and `0020`, which name the old table.
- **Stored data outside SQL, moved before it is read:** the same settings key once more in the
  kernel before the default source is seeded (the migration runs with the agent runtime, the
  seed may come first); `uploaded_by` of downloaded packages (`registry:<name>` →
  `source:<name>`); the setup keys of `@idaria/fast-path` in `installed.json` (`fast_path_*` →
  `fast_lane_*`), before plugin bootstrap, so an instance that had switched the fast lane off
  keeps it off.
- **Environment:** `REGISTRY_URLS` and `REGISTRY_FETCH_TIMEOUT_MS` are `PLUGIN_SOURCES` and
  `PLUGIN_SOURCE_FETCH_TIMEOUT_MS`. The kernel refuses to boot while an old one is set and
  names the new one.
- **Operator API:** `/api/v1/admin/plugin-sources`, `/api/v1/install/source/:id`,
  `/mcp-sources`, `/mcp-servers/from-source`; fields `sources`, `source`, `mcpSourceId`,
  `origin: 'catalog' | 'plugin_source'`, `sourceName`; codes `plugin_source.*`,
  `source_install.*`, `source_config.*`, `mcp_source_*`; audit actions `plugin_source.*` and
  `mcp_server.source_*`. The operator UI needs the matching release.
- **Fast lane:** package directory `harness-plugin-fast-lane`, service `fastLane@1`, omission
  value `fast_lane` (a manifest that still names `fast_path` is refused by name), setup keys
  `fast_lane_*` (a retired key that reaches the plugin refuses its activation,
  `config_key_retired`), `@idaria/channel-sdk` types `FastLaneDecision`,
  `FastLaneDecisionStep`, `FastLaneDecisionUi` and the stream field `done.fastLaneDecision`,
  decision task ids `fast-lane.*`, privacy jobs `fast-lane-triage`,
  `learned-fast-lane-example`, `fast-lane-answer-cache`, log prefix `[fast-lane]`.
- **Kept on purpose, each pinned by a test:** the plugin id and package name
  `@idaria/fast-path`, the memory paths `fastpath/plans.json` and `fastpath/answer-cache.json`,
  the vault owners `__registries__` and `@idaria/mcp-registry`, the hub wire format
  (`/registry/index.json` with the key `registry`, `/registry/mcp-catalog.json`), the hosts
  `registry.idaria.ai` and `hub.idaria.ai`, and the field names of third-party MCP registry
  APIs.
- **Tests:** `test/fastLaneVocabularyGuard.test.ts` and
  `test/pluginSourceVocabularyGuard.test.ts` keep the old spellings out;
  `test/sourceRenameMigration.pg.test.ts` runs `0159` twice against old-shaped rows;
  `test/fastLaneStoredConfig.test.ts` and `test/pluginSourceStoredNames.test.ts` cover the
  moves and the refusals.

**`@idaria/fast-path` is 0.8.0.** The package keeps its name (frozen plugin id) but its
exports are renamed without an alias (`FAST_PATH_SERVICE` → `FAST_LANE_SERVICE`,
`createFastPathService`, `parseFastPathTools`, `parseFastPathChannels` → the same with
`FastLane`), so the version takes the breaking step of a 0.x package. The canvas plugin
`@idaria/ui-orchestrator` up to 0.8.2 imports the old export as a value; it does not reach
that import, because it declares `kind: system-module` (installed: `kind_retired`) and
`compat.core` `>=1.139.0 <2.0` (upload and install refused). The canvas is out of service
until its current version is installed; `docs/upgrading.md` says so
(`test/fastLanePackageVersion.test.ts`). The fast lane guard no longer exempts files by a
shared file name (`index.ts`, `migrator.ts`, `agentRuntime.ts` are matched by path) and names
the one applied migration it allows.

### Changed — "privacy guard" is the Privacy Shield, the "verifier" is the fact check, in code, schema, API and environment (2026-12-11)

**Breaking.** The code follows the glossary for the two safety functions, as a hard cut with no
alias. The steps for administrators, plugin authors and clients of `/api/public/v1` are in
`docs/upgrading.md`; the decision record follows with the pull request that merges the wave.

- **Plugin ids and packages:** `@idaria/plugin-privacy-guard` is
  `@idaria/plugin-privacy-shield` (`packages/harness-plugin-privacy-shield`), `@idaria/verifier`
  is `@idaria/fact-check` (`packages/harness-fact-check`). The kernel moves the stored state
  before the installed registry loads (`src/plugins/safetyPluginRename.ts`): the entry and
  configuration in `installed.json`, the uninstall mark, the vault scope. Deny-list, cleared
  fields and an `enforce` fact check survive the update; `test/safetyPluginRename.test.ts`
  proves it.
- **Migrations:** core `0157_privacy_shield_fact_check.sql` moves both plugin ids in
  `agent_plugins` and the grant tables, the stored `_privacy_mode` value (`guarded` →
  `shielded`) and the fact check's setup keys (`verifier_*` → `fact_check_*`). Knowledge-graph
  series `0043_fact_check_tables.sql` renames `verifier_verdicts` and
  `verifier_contradictions` to `fact_check_verdicts` and `fact_check_contradictions` with their
  indexes and sequences and moves `token_usage.source` (`verifier` → `fact-check`). Memory
  series `0002_chat_session_fact_check_keys.sql` moves the message keys `verifier` and
  `verifierBlocked` of stored chat sessions. An image rollback across them is not possible;
  restore the backup instead.
- **Environment:** `IDARIA_PRIVACY_FORCE_GUARDED` is `IDARIA_PRIVACY_FORCE_SHIELDED`; the seven
  `VERIFIER_*` variables are `FACT_CHECK_*`. The kernel refuses to boot while an old one is set
  and names the new one (`src/retiredSafetyEnv.ts`). A stored old setup key refuses the fact
  check's activation with `config_key_retired`; a write of the mode `guarded` is refused.
- **Public API and stream:** the event `verifier` is `fact-check`, the field `verifier` is
  `factCheck`, `answerSource: "verifier-blocked"` is `"fact-check-blocked"`, also on
  `/api/public/v1`. The posture field `force_guarded` is `force_shielded`; the error codes
  `install.privacy_guard_required` and `privacy_guard_not_installed` say `privacy_shield`.
- **Contracts:** `@idaria/plugin-api` 2.0.0 (unreleased) exports `PrivacyShieldService`,
  `PRIVACY_FORCE_SHIELDED_ENV_VAR`, the mode `'shielded'`, `FactCheckEgressSummary`,
  `PrivacyFactCheckProjectionRequest`, `projectFactCheckText` and the stage `'fact-check'`.
  `@idaria/channel-sdk` exports the `FactCheck…` summary types, `SemanticAnswer.factCheck`,
  `composeFactCheckBlockedText`, `factCheckBlockedCause`, `factCheckSummaryHasEvidence` and
  the decoration `fact_check_badge`. `@idaria/llm-provider-api`: `ModelRole 'factCheck'`.
  Capability `factCheck@1`, turn hook `onFactCheckBlocked`, decision task
  `fact-check.evidence-judge`.
- **Kept on purpose:** the receipt key `verifierEgress` (receipts are hash-chained and signed,
  stored rows are not rewritten); audit rows; the other things called "verifier" (PKCE, SCRAM,
  Teams SSO, credential check, skill and plugin scanners, the receipt chain checker); generic
  guards (identity guard, SSRF guard, quality guard, …).
- **Guards:** `middleware/test/privacyShieldVocabularyGuard.test.ts` and
  `factCheckVocabularyGuard.test.ts` fail when a former word comes back;
  `retiredSafetyNames.test.ts` and `shieldFactCheckRenameMigration.pg.test.ts` prove the
  refusals and the migrations.
- **Follow-ups outside this repository:** the Operator UI (`byte5ai/idaria-admin`) and the
  channel and provider plugins read the renamed fields and have to ship in the same release.

### Removed — the plugin kind `extension` is gone (2026-12-11)

**Breaking.** The kernel no longer knows the manifest kind `extension` (ADR 0458): it left
`PluginKind` and `PLUGIN_KINDS`, and `effectiveKind`, which read it as `system-module`, is
deleted. A package that still declares the kind is refused by name and never loads: an
installed one is recorded `errored` with `kind_retired` and a message that names the kind to
update to (`system-function` or `model`), an upload answers `422 package.retired_kind`, an install
`422 install.retired_kind`. The store still lists such a package (`retired_kind` on the
record, readiness `kind_retired`), and it blocks its id: a built-in plugin of the same id does
not run in its place. Installing the current version starts the plugin without a restart and
keeps the grants both versions declare; a plugin that was inactive stays inactive and is not
started, and one blocked for another reason keeps that block. To free a blocked built-in id, uninstall the plugin and then remove its package. A hub version of that kind is no longer listed. The plugin egress
guard counts only kind `model` as a model plugin; the fallback for manifests with an
`llm_provider:` block is removed. Kind `agent` is unchanged. Before updating, install the
current version of every plugin that is still of kind `extension` ("Legacy" chip), the model
plugins first; see
`docs/upgrading.md`. No migration. The rules are PLG-125 to PLG-130 in
`docs/areas/plugin-platform.md`; PLG-8, PLG-55 and ADR 0014 no longer describe the kind as read. The Operator UI (`byte5ai/idaria-admin`) and the hub follow
in their own repositories.

### Changed — orb setup keeps node_modules when the lockfile is unchanged (2026-12-11)

`.agents/setup` reruns on every stale Amp orb snapshot, and `npm ci` deleted and
reinstalled `kernel` and `desktop` dependencies each time, about 20 s even with
nothing to change. Once the SQLite and Sharp probes pass, setup records the
lockfile hash, the hash of npm's installed-tree record
(`node_modules/.package-lock.json`) and the Node versions in
`node_modules/.idaria-orb-install`, and skips `npm ci` while they match. A changed
lockfile, a manual `npm install`, a new Node release (setup takes the newest of the `.nvmrc` major), a desktop pin change, a
failed probe or a missing `node_modules` still runs `npm ci`. Measured on an a1.medium orb: cold
setup 102 s (unchanged), warm rerun 65 s → 47 s; the kernel build is the remaining
46 s.

### Changed — the kernel runs on Node 26 LTS (2026-12-11)

The server images, the updater sidecar, development, CI and the desktop release build move from Node 22 to Node 26, the current LTS line (supported until April 2029; Node 22 reaches end of life in April 2027). The Node version is now written down as a major only: `.nvmrc` says `26`, `engines` says `>=26.0.0 <27`, and the images build on `node:26-slim` and `node:26-alpine` (DEP-17, ADR 0480). The release build pulls the base image anew (`pull: true`, also in the Compose source-build overlay), so Node patch and security releases reach the published images without a bump; a plain local `docker build` without `--pull`, nvm and CI runners use whatever 26.x they already have; Dependabot's `docker` entries are gone, as there is no patch version left to bump. The accepted cost: two builds of one commit can run different 26.x patches. `kernel/.nvmrc` and `scripts/check-node-version.mjs` are removed. The guard ran before `npm install` and before `npm test`; `engines` with `engine-strict` now refuses another major on install only, so nothing stops `npm test` on another Node after installing (accepted in ADR 0480). Its original reason is gone (better-sqlite3 v13, argon2, sharp and onnxruntime-node are N-API, so a Node major no longer breaks a binary). The image build now copies `kernel/.npmrc`, so `engine-strict` also fails a Docker build whose base image has a different major than `engines`. Every `setup-node` that hard-coded `22` reads `.nvmrc` now, and `.agents/setup` installs the newest release of its major. The kernel compiles against `@types/node` 24, the Node Electron 45 embeds for the desktop app, so a Node-26-only API fails the typecheck instead of the desktop app; Dependabot ignores `@types/node` majors in `/kernel`. The one type error this surfaced (`teamsSsoVerifier.ts` used webcrypto's `JsonWebKey` where `createPublicKey` takes `node:crypto`'s) is fixed. Node 26 ships npm 11.21, which still runs dependency install scripts but warns for each one that no `allowScripts` entry in `package.json` approves. The desktop app keeps running the kernel on Electron's Node 24. Operators of Docker installs get the new base image with the next release; nothing to configure. Developers: `nvm install 26 && nvm use`. The admin UI (`byte5ai/idaria-admin`) moves in its own PR and a pin bump here.

### `main` is protected by one ruleset, with a code owner's approval

The ruleset "Protect Main" now holds every rule for `main`: one approving review from a code owner, stale approvals dismissed on push, the most recent push approved by someone other than its pusher, resolved review threads, squash as the only merge method, the five required checks (still not strict) and no deletion or force push. The classic branch protection is removed, so there is one place to change. The owner's bypass moved from "always" to pull-request mode: an emergency merge still works, a direct push to `main` no longer does. In the repository settings merge commits and rebase merges are off, and merged branches are deleted. ADR 0454's approval rule is now enforced (#2772). CIP-12, CIP-14, ADRs 0437 and 0454, AGENTS.md and CONTRIBUTING.md describe the new state.

### Changed — the kernel's source lives in `kernel/` (2026-12-11)

**Breaking for source builds and for everyone who works in a checkout; an installed instance
notices nothing.** The top-level folder `middleware/` is `kernel/` (ADR 0479, rule DEP-16): 4,152
files moved, and every path follows, in the `Dockerfile`, `.dockerignore`, `.gitignore`, the Compose
files (`env_file` reads `kernel/compose.defaults.env` and the optional `kernel/.env`), the
workflows and CI scripts (`working-directory`, cache paths, path filters, Dependabot directories,
the composite action `.github/actions/kernel-setup`), `scripts/`, `desktop/` and the docs. A local
`middleware/.env` is **not** read any more and nothing warns about it: move it to `kernel/.env` by
hand. Internal names follow: the workspace's npm name is `idaria-kernel`, `MIDDLEWARE_ROOT` /
`middlewareRoot` / `MIDDLEWARE_DIR` are `KERNEL_ROOT` / `kernelRoot` / `KERNEL_DIR`, the log
prefix `[middleware]` is `[kernel]` (log filters on the old prefix stop matching), the instance
migration tool takes `--kernel-dir` / `REBRAND_KERNEL_DIR`, and
`docs/middleware-agent-handoff.md` is `docs/kernel-agent-handoff.md`. Comments, model-facing texts
and living docs say "kernel" where they meant the product's backend; "middleware" as an Express
request handler stays. No migration, no schema change, no plugin-api change; the four SDK packages
only carry a new `repository.directory`.

**Frozen, on purpose** (an installed instance or branch protection holds them): the Compose
service `middleware` and its DNS name, the volume `middleware-data`, the image
`ghcr.io/byte5ai/idaria-middleware`, the Render service and Fly app names with
`fly/middleware.fly.toml`, `UPDATER_SERVICES` and the `UPDATER_FLY_*_MIDDLEWARE` names derived
from it, `MIDDLEWARE_URL` of idaria Admin, the Teams template placeholder `MIDDLEWARE_HOST`, the
desktop bundle folder `idaria/middleware`, and the CI job ids and required check names
(`middleware (lint + typecheck + test)`, `audit (high+critical block) (middleware)`; the audit
matrix now names the directory `kernel` and keeps the check name through an explicit job name).
History is not rewritten (`docs/CHANGELOG.md`, the journal, earlier fragments, upgrade notes of
released versions, `specs/`, applied migrations, earlier ADR file names).

`kernel/test/kernelFolderVocabularyGuard.test.ts` fails when a tracked path starts with
`middleware/`, when a build file or living document names a path under it, or when the word
returns in `kernel/src`, `kernel/packages`, `kernel/test` or `kernel/migrations` outside its
allow-list; it also pins the frozen names where they are set. **For parallel sessions:** a pull
request opened before this move that *adds* a file under `middleware/` recreates the folder when
it merges; merge `main` into the branch first and move the file. Other repositories that name the
path (idaria Admin's comments and token script, plugin repositories that build the SDK from
`<clone>/middleware`, the moderator plugin's acceptance matrix, `infra/`) follow separately; the
list is in `docs/upgrading.md`.

### Changed — "sub-agent" is "helper" in code, schema, API and environment; plugin-api 2.0.0 (ADR 0462, 2026-12-11)

**Breaking.** The code follows the glossary: what one agent runs inside itself is a helper.
The former word and "internal helper" are gone from identifiers, files, HTTP routes and fields,
stored names and values, environment variables, log prefixes and model-facing text, with no
alias. Details and the steps for operators and plugin authors are in `docs/upgrading.md`; the
decision and the full list of names are in ADR 0462.

- **Migrations:** core `0153_agent_helpers.sql` renames the table `agent_subagents` to
  `agent_helpers`, the column `agent_tool_grants.subagent_id` to `helper_id`, their
  constraints, indexes and the notify trigger, replaces `notify_agents_changed()`, and moves
  `mcp_call_log.caller_kind` (`subagent` → `helper`, CHECK narrowed), `tasks.kind`
  (`subagent.<name>` → `helper.<name>`) and the privacy pseudo-tool in
  `privacy_field_candidates`. Knowledge-graph series `0042_helper_usage_source.sql` moves
  `token_usage.source` (`sub-agent …` → `helper …`). Admin audit rows keep their old action and
  target strings. An image rollback across `0153` is not possible; restore the backup instead.
- **Environment:** `SUB_AGENT_MODEL`, `SUB_AGENT_MAX_TOKENS`, `SUB_AGENT_MAX_ITERATIONS`,
  `SUB_AGENT_EFFORT` and `LONG_RUNNING_SUBAGENT_TOOLS` are `HELPER_MODEL`, `HELPER_MAX_TOKENS`,
  `HELPER_MAX_ITERATIONS`, `HELPER_EFFORT` and `LONG_RUNNING_HELPER_TOOLS`. The kernel refuses
  to boot while an old one is set and names the new one. The orchestrator config key
  `sub_agent_model` is `helper_model`; a stored old key refuses the activation.
- **Packages:** `@idaria/plugin-api` 2.0.0 (types renamed to `LocalHelperTool…`, `HelperNode`,
  `AgentGraph.helpers`, `ToolGrantNode.helperId`, `EdgeKind 'helper'`,
  `PrivacyHelperResultV4Request`, `helperResultV4`), `@idaria/llm-provider-api` 0.2.0
  (`ModelRole 'helper'`), `@idaria/channel-sdk` 0.5.0 (`RunAgentInvocation.helper`, peer
  plugin-api `^2.0.0`). Built-in manifests, boilerplates and the default `compat.core` are
  `">=2.0 <3.0"`; a plugin whose range ends below 2.0 is refused at upload and install.
- **Removed:** `ctx.subAgent`, `SubAgentAccessor`, its four error classes, the manifest
  permission `permissions.subAgents` and the reserved service-name prefix behind it. A plugin
  asking an agent was never a helper, and nothing published the service it resolved. A manifest
  that still declares the permission is rejected by name on load and answers
  `422 package.retired_permission` on upload.
- **Operator API:** `/api/v1/operator/agents/:slug/subagents[/:id]` is `…/helpers[/:id]`;
  `subagent_not_found` is `helper_not_found`; graph and grant fields say `helpers`, `helperId`,
  `helperName`, `helper_id`, `helper:<uuid>` and `'helper'`. The archetype omission `sub_agent`
  is `helper`. The operator UI (`byte5ai/idaria-admin`) and the plugin repositories follow in
  their own pull requests and have to ship in the same release.
- **Guard:** `middleware/test/helperVocabularyGuard.test.ts` fails when a former word comes
  back; `helperRetiredNames.test.ts` and `helperRenameMigration.pg.test.ts` prove the refusals
  and the migration.
- **Docs:** `AGENTS.md` (the routing table says "Helfer"), `docs/middleware-agent-handoff.md`,
  `docs/security-architecture.md`, `docs/creating-plugins.md` and the other guides use the word;
  `middleware/.env.example` lists the new variables.

### Changed — a named set of people is a `group` in code, its people are `members` (2026-12-11)

**Breaking, no rollback.** The people-group meaning of `role` is spelled `group` everywhere, and
`holder` of such a group is `member` (ADR 0463, superseding the naming of ADR 0110, ADR 0130 and
the clause "the code name stays `role`" of ADR 0424). Principal `role:<key>` is `group:<key>`,
`Principal` is `{ kind: 'group', groupKey }`; routes `/api/v1/operator/conductors/roles[/:key[/holders]]`
are `/groups[/:key[/members]]` with `{ groups }`, `{ group }`, `{ members }`, `memberId` and codes
`conductor.group_*`; `/api/v1/admin/audience-grants/roles[/deny]` is `/groups[/deny]` with
`groupKey`; a workflow graph says `human.principal.kind: 'group'`, a template `slots.groups` and
`slot:group:<key>`; the run error is `no_group_member`, the validation code `unknown_group_ref`.
Migrations: core **`0154_group_principals.sql`** renames `audience_role_grants` /
`audience_role_denials` to `audience_group_*` (`group_key`), rewrites `role:<key>` in
`agent_availability_principals` and `plugin_access_scope_grants` with their CHECKs, the kind
`role` in the credential tables, `audience_direct_*` and `dev_job_gates`, and renames
`dev_repos.approver_role_key`; Conductor **`0023_groups.sql`** renames `conductor_roles` to
`conductor_groups` and `conductor_role_assignments` to `conductor_group_members` (`group_key`,
`member_id`), the change trigger and function, and rewrites `conductor_awaits.principal_kind`,
the run error code and the JSON of workflow versions, drafts and template manifests. Both are
idempotent; `test/groupRenameMigrations.pg.test.ts` runs them against rows the earlier files
wrote. A live workflow with the slug `groups` is renamed to `groups-workflow` by
the Conductor migration, with a notice in the boot log; a removed one is left alone. Rows of `admin_audit` are not
rewritten; new rows use `conductor.group_*` and `conductor-group:<key>`. A graph or template in
the old spelling is refused by name (`retired_principal_kind`, `template_retired_slot_kind`).
`holder` stays for the holder of an await (`not_a_holder`, `resolvedHolders`), of a reservation
and for `holder_unreachable`. The `group:` prefix shared with `ScopeId` is shown harmless in ADR
0463 and pinned by `test/groupPrincipalScopeSeparation.test.ts`;
`test/groupVocabularyGuard.test.ts` keeps the old spelling out. After the migrations an older
image cannot read the schema: back up the database before the update (`docs/upgrading.md`). The
bundled workflow templates and the workflow builder's prompt say group ("Freigabegruppe"). The
Operator UI (`byte5ai/idaria-admin`), channel plugins built against `@idaria/channel-sdk` and
plugins that ship Conductor templates or read `TargetedSendResult.resolution` follow in their
own repositories.

### Changed — the glossary of 2026-12-08 is the binding terminology (2026-12-11)

`docs/terminology.md` now carries the unified glossary that was collected as a proposal (Confluence "idaria - Glossar", PR #2666; `docs/glossar.md` from that proposal goes into `terminology.md` and is not kept as a file). The rule changes: English stays where the industry uses the word (Tool, Trigger, Chat, Kernel, Secret, Vault, Tenant, Provider), one word names one thing, and the person who runs an instance is the Administrator. New product words: Moderator and Moderation (formerly Facilitator, Facilitation), Blueprint (Archetype), System function (System module), Chat (Conversation), Helper (internal helper, sub-agent), Bot (channel identity); in German "Konsultation" is agent asks agent and "Rückfrage" is agent asks person, the reverse of before. New entries cover Account, Store, Source, Evidence, Excerpt, Acknowledgement, Approval, Process, Run, Schedule, Memory entry, Knowledge graph and Sign-in as the user, and the file gained the sections "Naming rules", "Split words" and "Open points".

Five ADRs hold the decisions: ADR 0464 (naming rule), 0465 (System function), 0455 (Konsultation and Rückfrage), 0456 (Moderator), 0457 (Blueprint). The first two carried the numbers 0453 and 0454 on the branch and were renumbered, because `main` gave those numbers to the release and code-owner ADRs. Their rules are DOC-24 to DOC-29 in `docs/areas/product-docs.md`. The ADRs and area specs written before keep their decisions and rules; their prose uses the glossary words, and a retired word stays only where it is a code name. The specs 2042 and 2043 use the new product words in prose; identifiers, manifest kinds, package names and the directory `specs/2043-native-facilitators` are unchanged.

No code changes. A new column "Code name today" in `terminology.md` says for each differing identifier whether it changes (`role` → `group`, `sub-agent` → `helper`, `persona` → `personality`, `persona_skill` → `working_mode`; the plugin kind `extension` is removed in the same pull request, ADR 0458) or is still open (`operator`, `conversation`, `facilitator`, `archetype`, `orchestrator`, `system-module` and others). Each rename follows in a pull request of its own; the UI texts follow in `byte5ai/idaria-admin`.

### Code names of the glossary, wave R3: what the integration of the seven units fixed

The seven units of the wave (admin, agent runtime, blueprint and moderator, bot / clarifying
question / sign-in mode / acknowledgement, chat, Privacy Shield and fact check, plugin source and
fast lane) were merged into one branch. The integration found and fixed:

- **Stored data that a rename missed.** Routines migration `0017_routine_run_trace_agent_names.sql`
  moves the key `agentToolCalls` and the agent context in stored run traces. Memory migration
  `0003_chat_session_fast_lane_decision.sql` moves `fastLaneDecision` in stored web chats.
  Conductor `0024` also rewrites the `pass` map and the `stepResult` filter path of stored
  workflow triggers; core `0161` also moves the payload of trigger occurrences that wait to fire
  and the payload of persisted invites; core `0160` renames the CHECK constraints of the send log
  with its table.
- **The knowledge graph moves its agent runtime names after the start**, in batches
  (`agentRuntimeNamesBackfill.ts`, ledger row `backfill:agent_runtime_names`), instead of in a
  migration: a table-wide rewrite did not fit in the 10 s a plugin has to activate.
- **Bot presence** reads the topic of a stored Bot Framework reference under Microsoft's key
  again (`conversation.name`).
- **A hook bound to a chat or meeting does not hear an event that names its chat by the retired
  payload key** (`src/triggers/retiredEventPayloadKey.ts`); before, version skew widened the hook
  to every chat.
- **Two replicas booting together**: the one that loses the rename of the core ledger goes on
  instead of exiting once.
- **The instance migration of the rebrand** lists each table a later migration renames under both
  names, so it finds them on the schema of the old kernel.
- `@idaria/fast-path` is 0.8.0 (runtime exports renamed under the same id) and
  `@idaria/plugin-ui-helpers` is 0.2.2 (comments changed; ADR 0405).
- The list of renamed admin routes in `docs/upgrading.md` is generated from the code
  (`middleware/scripts/http-routes.mjs`) and pinned by `upgradingRenamedRoutes.test.ts`.
- New tests: `mutationCatalogFinds` (every hand mutant still finds its code),
  `coreLedgerAdoptionRace`, `botPresenceStoredRef.pg`, `chatSessionFastLaneDecisionMigration.pg`,
  `fastLanePackageVersion`, `rebrand/renamedTableLocations`.
- ADRs 0466 to 0478 record the thirteen code names; their rules are in the area specs (AGT-155,
  FAC-28, PRV-37, TRN-41 to TRN-44, CHN-27 to CHN-29, MCP-48 to MCP-50, PLG-135, PLG-136, AUT-57,
  AUT-58, MEM-42, DOC-31).

**Channel plugins must follow in the same step:** the kernel's delivery reference
`{ kind: "channel", channelId, conversationId }` is stored as `chatId` after the update, and an
event's chat is read from the payload key `chatId` only (`docs/upgrading.md`).

### Glossary code names: the four renames are merged, with the review fixes

The four rename units (ADR 0459 to 0463) are merged into one branch. On top of them:

- **A manifest that still uses a retired name is refused by name at every door**
  (`src/plugins/retiredManifestNames.ts`). Until now the named message only reached the kernel
  log and an upload answered `422 package.manifest_invalid`. Now `permissions.subAgents`,
  `archetype.omits` / `omission_reasons` with `persona_skill` or `sub_agent`, and
  `agent_templates[].persona` answer `422 package.retired_permission` /
  `package.retired_manifest_name` at upload and `422 install.retired_permission` /
  `install.retired_manifest_name` at install, with field, old name and new name. An installed
  plugin with such a manifest is recorded at boot as `errored` with the new activation code
  `manifest_name_retired`; uploading a corrected version lifts that and starts it.
- **A stored `sub_agent_model`** leaves the kernel running and the agent runtime
  (`@idaria/orchestrator`) blocked at once with the new activation code `config_key_retired`
  and a message naming `helper_model`; the next start tries again, so removing the key is
  enough.
- **Migrations 0154 (core) and Conductor 0023 no longer stop on a workflow with the slug
  `groups`.** A removed workflow is ignored; a live one is renamed to `groups-workflow` (with
  a number if that is taken), workflow triggers that name it follow, and the boot log carries
  `conductor.reserved_slug_renamed` (the Conductor migrator now logs notices a migration
  raises by code).
- **Docs:** `compat.core` examples say `">=2.0 <3.0"` and state the rule.
- `KERNEL_SQL_RELATIONS` keeps `agent_persona_skills` and `agent_subagents` (migrations 0006
  and 0003 still create them).
- The guard for the former kind name also finds the two words wrapped over a comment line
  break; five such comments say "system function" now. ADR 0458 and its changelog entry name
  `system-function` as the kind to update to.
- ADR 0460 names the types as they are in the code (`AgentRuntimeConfig.workingModes`,
  `HydrateDeps`). Comments and test names that said "personality" for a working mode are
  corrected, and the persona guard exempts only the `.sql` files of a migration series.
- `docs/upgrading.md` says that an `.env` copied from `.env.example` carries three of the
  renamed `SUB_AGENT_*` variables. Two comments in `coreCompat.ts` no longer present the 1.x
  range of old packages as 2.x.
- Migration 0154 lets an access-scope binding stored at the 320-character limit keep its
  place after `role:` became `group:` (the column check allows 321; the kernel still writes
  at most 320).
- Six comments that meant an operator role or a database role say "role" again, and the
  group guard also catches a negated comparison (`kind !== 'role'`).
- **ADRs 0459 to 0463 take the shape of ADR 0451** (no status, at most 700 words, no paths); their
  rules are in the area specs: PLG-131 (kind `system-function`), PLG-132 (a renamed manifest word
  is refused by name), PLG-133 (plugin-api 2.0.0), PLG-134 (retired environment variables and
  config key), AGT-152 (working mode), AGT-153 (personality), AGT-154 (helper), AUT-56 (group
  principal, stored principals, the two `group:` forms), CON-40 (groups in Conductor), CON-41
  (reserved slug `groups`), DOC-30 (the hard cut and its four guards). Rules that named an old
  code name say the new one (among them PLG-8, PLG-9, PLG-55, PLG-125, AGT-6, AGT-50, AGT-123,
  AGT-151, AUT-39, AUT-50, CON-13, FAC-4, MOD-3, DOC-25, DOC-26), and `docs/terminology.md`
  lists the five code names as done.

### Removed — the desktop app; idaria ships as a server only (2026-12-11)

The Electron desktop app is discontinued ([ADR 0481](adr/0481-idaria-ships-as-a-server-only.md)). Recent releases showed five or six installer downloads each, about what the release pipeline's own smoke test fetches, while the app cost a second Node major for the kernel, an Intel macOS build, two security exceptions in the kernel and a reserved GitHub latest flag. Removed: `desktop/`, the `desktop-apps.yml` and `desktop-upgrade-smoke.yml` workflows and their scripts, the `desktop (typecheck + test)` CI job, the `audit (high+critical block) (desktop)` leg and the `/desktop` Dependabot block. In the kernel, `IDARIA_DESKTOP_EMBEDDED` is gone: the first-admin wizard always asks for the setup token (an `ADMIN_BOOTSTRAP_*` env seed still creates the first admin without one), an MCP OAuth flow started from a session never completes in a browser without a signed-in session (user keys are compared, MCP-23; Teams SSO flows keep their own route), and the update platform is `fly` or `unknown`; a leftover `IDARIA_DESKTOP_EMBEDDED` in an env file is ignored. `IDARIA_EMBEDDED_DB` is gone too: the knowledge graph reads its DSN from the vault only, as servers always did. After publishing, the release workflow now moves GitHub's latest flag to the highest published version (best effort: a failure warns and leaves the flag where it was, see DEP-6). ADRs 0153 and 0154 and the desktop area spec are retired (`docs/adr/REDIRECTS.md`); ADR 0158 and rules AUT-36, MCP-23, MCP-24, DEP-2, DEP-4, DEP-6, DEP-13, CIP-1, CIP-5, CIP-6, CIP-9, CIP-10, CIP-12, MCP-17, MCP-18, MEM-1 and MEM-41 changed. Generic options built for the desktop stay (`IDARIA_DB_REQUIRE_SCRAM`, the filesystem attachment store, `IDARIA_EMBEDDING_MODEL_DIR`, mDNS). **For desktop users:** installed apps keep running their version but get no further updates; move to a server install (Docker Compose). **For admins:** the required checks of the `main` ruleset are now `middleware`, `schema` and `audit (high+critical block) (middleware)`; the two desktop checks have to be removed there, or every pull request waits for checks that never report.

### Changed — dependency refresh within the declared ranges (2026-12-11)

Updates the kernel dependencies that have newer releases inside their declared ranges: `@anthropic-ai/sdk` 1.14.0 → 1.20.0, `@modelcontextprotocol/client`, `core` and `server` 2.4.0 → 2.5.0, `openai` 7.69.0 → 7.72.0, `@aws-sdk/client-s3` 3.1184.0 → 3.1189.0, `better-sqlite3` 13.0.3 → 13.2.0, `sharp` 0.35.5 → 0.35.6, `jose` 6.2.19 → 6.3.1, `croner` 11.0.1 → 11.1.0, `docx` 9.15.4 → 9.16.2, `mammoth` 1.13.0 → 1.13.1, `undici` 8.14.0 → 8.14.1, `ws` 8.23.1 → 8.23.2, plus `eslint`, `typescript-eslint` and `@types/react` patches. The `@azure/msal-node` override under `@azure/identity` (the advisory fix from #1509) moves from 7.1.2 to 7.2.4, so `@azure/identity` and the root stay on one copy. The open Dependabot updates land here too: the ranges of `undici` (`^8.14.1`), `ws` (`^8.23.2`) and `typescript-eslint` (`^8.75.0`) now start at the versions above, and the desktop app moves to `electron` 45.7.0 and `@types/node` 24.19.5. The kernel's `@types/node` stays on 24.19.5 with the Node 26 change, and Dependabot's Node base-image bumps are replaced by the `node:26` tags. No major versions: React 19, TypeScript 7, `@types/node` (moves with the Node 26 PR) and `@huggingface/transformers` 4 (its own migration) stay out on purpose.

### Changed — "conversation" is "chat" in code, schema, API and environment (wave R3, 2026-12-11)

**Breaking.** The code follows the glossary: the place people and agents talk in is a chat.
The former word is gone from identifiers, files, HTTP fields, stored names and values,
environment variables, kernel service names, log prefixes and model-facing text, with no alias.
The steps for operators, API callers and plugin authors are in `docs/upgrading.md`.
`middleware/test/chatVocabularyGuard.test.ts` keeps the word out of `middleware/src`,
`middleware/packages` and `middleware/test`; its allow-list names every frozen name with the
reason.

- **Migrations:** core `0161_conversation_to_chat.sql` renames nine tables
  (`conversation_message_subscriptions`, `conversation_message_events`,
  `conversation_process_messages`, `conversation_reservations`, `conversation_link_requests`,
  `conversation_team_invites`, `conversation_agent_presence`, `conversation_room_access`,
  `observed_conversation_invites` → `chat_…`), their constraints, indexes and the event
  sequence, the columns `conversation_id`, `conversation_key`, `conversation_ref` and
  `channel_conversation_id` (→ `chat_id`, `chat_key`, `chat_ref`, `channel_chat_id`) and
  `memory_purge_audit.conversation_deleted` (→ `chat_history_deleted`); replaces the notify
  function and trigger (NOTIFY channel `chat_message_subscriptions_changed`); and moves stored
  values: `agent_triggers.context_kind` with its CHECK, `agent_triggers.target.kind`, the three
  kernel trigger events (`conversation.*` → `chat.*`), the paths `ctx.conversationId` and
  `event.conversationId` in stored filters and actions, `execution_scopes.targets`,
  `execution_authorizations.target`, the kernel's own delivery references, open card questions
  (`candidates: 'chat_members'`) and `agent_plugins.config.ai_disclosure_frequency`
  (`per_conversation` → `per_chat`). Knowledge-graph `0044_conversation_to_chat.sql` renames
  `teams_conversation_refs` to `teams_chat_refs` and `teams_attachments.conversation_id`.
  Conductor `0024_conversation_to_chat.sql` renames `conductor_channel_bindings.conversation_ref`
  and moves the run context key and the paths in stored workflow graphs. Routines
  `0015_conversation_to_chat.sql` renames `routines.conversation_ref`. A Bot Framework
  reference keeps Microsoft's keys. An image rollback across these files is not possible;
  restore the backup instead.
- **Memory keys do not change.** The hashed tuple of a chat scope keeps its first part
  (`CHAT_SCOPE_MEMORY_KEY_KIND` in `harness-channel-sdk/src/turnOrigin.ts`), pinned by
  `middleware/test/chatScopeMemoryKeyFrozen.test.ts`.
- **Environment:** `CONVERSATION_MESSAGES_GRACE_MS`, `…_MAX_AGE_DAYS`, `…_PURGE_INTERVAL_MS`,
  `…_LISTEN` and `…_RECONCILE_INTERVAL_MS` are `CHAT_MESSAGES_…`. The kernel refuses to boot
  while an old one is set and names the new one (`src/retiredChatEnv.ts`).
- **Configuration:** the disclosure frequency `per_conversation` is `per_chat`; a stored value
  is moved at boot (`src/plugins/chatStoredConfig.ts`) and in migration 0161.
- **API:** the body field of `POST /api/public/v1/chat` is `chatId`. Operator and plugin
  routes carry `chatId` / `chat_id` / `chatRef`; codes follow (`chat_busy`,
  `conductor.discussion_chat_busy`, `triggers.chat_unknown`, `unsupported_chat`, `no_chat`,
  `direct_chat`, `not_in_chat`).
- **Plugins:** the kernel services are `chatMessages@2`, `chatSend@2`, `chatRosters`,
  `chatEvents`, `chatContext@1` and `facilitatorChats@1`, the blueprint addition is
  `chat_messages`. A manifest that names an old one is refused by name at upload, install and
  boot (`src/plugins/retiredChatManifestNames.ts`). `@idaria/plugin-api` stays 2.0.0 with the
  renamed types (`Chat…`, `LinkedChat…`, `ChatHistoryTurn`); `@idaria/channel-sdk` renames
  `ChatRoster…`, `ChatSendProvider`, `ChatMessageEvent`, `ChatHistoryStore` and
  `chatPrincipal`. The Teams, Telegram, Discord and Slack channel plugins, the facilitator
  and the operator UI must follow in the same release.
- **Schema CI:** `middleware/scripts/migration-reapply-skips.mjs` reads a new declaration
  `-- renames-table: <old> <new>`; an earlier file that creates or alters a renamed table is
  left out of the second apply pass.

### Changed — bot, clarifying question, sign-in mode and acknowledgement in code, schema and API (2026-12-11)

**Breaking.** The code follows four more glossary words, with no alias for the old names. The
steps for administrators, plugin authors and API clients are in `docs/upgrading.md`.

- **Bot.** An agent's own account on a channel is its bot: table `agent_bots`, routes
  `/api/v1/operator/agents/:slug/bots[/:channelType]` (answer field `bot`), agent list field
  `own_bot_channels`, blueprint manifest words `requires: [own_bot]` and `adds: [own_bot_send]`,
  plugin-api `asOwnBot` and `ownBotChannelTypes`, error codes `agent_has_bot`, `bot_not_found`,
  `bot_release_failed`, `agent_bots_unavailable`, audit actions `agent.bot.set|delete`. A person's
  account on a channel is still a channel identity (`ChannelIdentity`, `channel_identity.link`).
- **Clarifying question.** `pendingClarifyingQuestion` / `PendingClarifyingQuestion` on a turn
  result and on the stream's `done`, the in-band tool-result key `_pendingClarifyingQuestion`, the
  Builder route `POST /drafts/:id/clarifying-question/:choiceId` and its events
  `clarifying_question_required|resolved`. The tool the model calls is still `ask_user_choice`.
- **Sign-in mode.** An MCP server's `delegation` is its sign-in mode: column
  `mcp_servers.sign_in_mode`, route `PUT /mcp-servers/:id/sign-in-mode`, field `signInMode`,
  catalog key `recommended_sign_in_mode`, error codes `invalid_sign_in_mode`,
  `sign_in_mode_confirmation_required`, `sign_in_mode_identity_unresolved`, audit action
  `mcp_server.sign_in_mode_change`. The values `per_user` and `service` are unchanged.
- **Acknowledgement.** The administrator's yes to a verdict: tables
  `skill_verdict_acknowledgements` and `mcp_tool_verdict_acknowledgements`, columns
  `acknowledged_by|at` (and `acknowledged_severity` on `plugin_verdicts`), routes
  `POST …/verdict/acknowledgement` (skills, MCP tools, store plugins), error codes
  `mcp_server_has_unacknowledged_risks`, `mcp_tool_unacknowledged_risk`,
  `store.acknowledgement_failed`, audit action `mcp_server.verdict_acknowledgement`. Receipts and
  the acknowledgement of a workflow incident are untouched.
- **Migration:** core `0158_bot_sign_in_mode_acknowledgement.sql` renames the three tables, their
  constraints, indexes and triggers, the eight columns and the CHECK
  `mcp_servers_sign_in_mode_chk`. No row and no stored value changes; rows of `admin_audit` keep
  the action names they were written with. It is not undone by an image rollback.
- **Refused by name, not read:** a blueprint manifest with `own_channel_identity` or
  `own_identity_send` (upload, install, boot); a request body with `delegation` on the two MCP
  routes (`400 retired_field`); a catalog document with `recommended_delegation` (the source is
  skipped and logged). A plugin tool result that still carries `_pendingUserChoice` raises no card
  and is logged with the key to write.
- **Tests:** `botVocabularyGuard`, `clarifyingQuestionVocabularyGuard`,
  `signInModeVocabularyGuard`, `acknowledgementVocabularyGuard` (old names stay out, frozen names
  stay), `botSignInModeAcknowledgementMigration.pg` (0158 against old-shaped data),
  `mcpSignInModeBackfillMigration.pg` (the gate now covers both names of the column),
  `retiredManifestNames`, `retiredClarifyingQuestionKey`, `mcpCuratedCatalog`, `mcpGrantsRoute`.
- **Not renamed, a later step:** the channel SDK's `AgentIdentityProvider` contract, the Teams
  tables `agent_teams_identities`, the route `/teams-identity` and the send outcome `no_identity`.

### `archetype` is `blueprint`, `facilitator` is `moderator` (ADR 0456, ADR 0457) — breaking

The code now says what the glossary says: an agent is built from a **blueprint**, the agent
that leads a group through a process is a **moderator**, the process is a **moderation**.
The cut is hard, without alias or dual read. Migration `0155_agent_blueprints` renames the
table `agent_archetypes` to `agent_blueprints`, the columns `agents.archetype` and
`agents.archetype_settings`, their constraints, the immutability trigger with its function,
and the stored values `archetype_process`, `archetype_plugin_removed` and "archetype plugin
removed". Migration `0156_moderator_moderation` moves the blueprint id `facilitator` to
`moderator` (registry row, agents, tombstones), replaces the default-agent refusal by
`agent_default_entries_refuse_moderator`, renames the trigger context `facilitation` to
`moderation` and rewrites the neutrality contract in stored identity prompts. Both declare
their column renames for the CI re-apply pass. The manifest kind `archetype` is a retired
kind (`package.retired_kind`, `install.retired_kind`, `kind_retired` at boot); the block
`archetype:`, the template key `archetype` and the id `facilitator` are refused by name, as
are the body field `archetype` and the value `facilitator` on `POST /operator/agents`.
Renamed in `@idaria/plugin-api` (still 2.0.0): `AgentProfile.blueprint` and
`.blueprintSettings`, `blueprintProcessesServiceName` and the `BlueprintProcess*` types,
`MODERATION_ENGINE_CAPABILITY` (`moderationEngine@1`), `MODERATION_FOLLOWUP_SERVICE_NAME`
(`moderation.followup`), `ModerationFollowupService`, `FollowupGrant.moderationId`, the
reason `blueprint_plugin_removed`; in the channel SDK the decoration id `moderation_poll`.
Operator API: `/operator/blueprints`, `/agents/:slug/blueprint-settings`,
`/agents/moderation-engine`, the fields `blueprint` and `blueprint_settings`, the codes
`blueprint_omission`, `blueprint_omits` and `moderator_contract_violation`. Kept on purpose:
the plugin id `@idaria/agent-facilitator` with its schema and roles, the HMAC label
`idaria:archetype-db:v1:`, rows of the admin audit log, and the old relation names in
`kernelSqlRelations.ts`. `blueprintVocabularyGuard.test.ts` and
`moderatorVocabularyGuard.test.ts` fail when an old word comes back;
`blueprintModeratorRenameMigrations.pg.test.ts` runs both migrations on old-shaped rows.
The operator UI and the moderation engine plugin need their matching release; steps in
`docs/upgrading.md`.

### Changed — the code says "agent runtime" and "management layer" (2026-12-11)

**Breaking.** The former word for the code that runs an agent's turns is gone from the code, as
a hard cut without aliases. The runtime is the **agent runtime** (`AgentRuntime`,
`buildAgentRuntime`, `AgentRuntimeRegistry`, service `agentRuntimeRegistry@1`, directories
`packages/harness-agent-runtime` and `harness-agent-runtime-extras`, tests under
`test/agentRuntime/`); what is deterministic below it is the **management layer**
(`management_layer_unavailable`, `createChannelDispatcher`, `applyCoreMigrations`, ledger
`_core_migrations`). Stored data follows: core migration `0162` moves the per-agent private
memory tree to `/memories/private/<slug>/` with its discretion labels, routines migration `0016`
renames the routine target's profile key to `agentProfile`, routines migration `0017` moves the
key `agentToolCalls` and the runtime's own `agentContext` inside stored `routine_runs.run_trace`,
and the knowledge-graph plugin moves the usage source, the tool-call context and file references
in node properties to the new values after it has started, in background batches recorded as
`backfill:agent_runtime_names` in `_graph_migrations` (`agentRuntimeNamesBackfill.ts`; not a
migration file, because the rewrite grows with the graph and the plugin's start is capped at 10
seconds), and the migrator renames the core ledger before it reads it. The environment
variables are `AGENT_RUNTIME_MODEL`, `AGENT_RUNTIME_MAX_TOKENS`, `AGENT_RUNTIME_MODEL_ROUTING`
and `CORE_MIGRATIONS_DIR`; an old name that is still set refuses boot. The plugin's setup keys
are `model`, `max_tokens` and `model_routing`; the keys the first boot had seeded under the old
names are moved before the plugin is activated, and an old key written afterwards leaves the
plugin not started with `config_key_retired`. A memory seed directory with the old per-agent folder is refused by
name. The memory scope is `private:<slug>:*`, the `ModelRole` value is `agent`, run traces
answer `agentToolCalls`, the routes answer `/mcp-agents`, `agent_not_found` and
`agent_runtime_failure`. The plugin ids and npm names `@idaria/orchestrator`,
`@idaria/orchestrator-extras` and `@idaria/ui-orchestrator` stay, because they key installed
plugins, grants and vault scopes; `test/agentRuntimeVocabularyGuard.test.ts` keeps the word out
of everything else and pins those ids. Rollback past the data step is not possible without the
database backup; `docs/upgrading.md` lists what an administrator has to change.

### Changed — the administrator is `admin` in code, routes and stored values (2026-12-11)

**Breaking.** The person who runs an instance is the administrator; identifiers, files, routes,
fields, codes and stored values say `admin` where they said `operator`, and prose says
"administrator" (German: "Administrator" instead of "Betreiber"). The cut is hard, without
aliases. Routes under `/api/v1/operator/` are served under `/api/v1/admin/`; skill promotion
moved from `/api/v1/admin/skills` to `/api/v1/admin/skill-promotions` to make room for the
skill management. `OPERATOR_TOOLS_DAILY_MODEL_CALLS` is `ADMIN_TOOLS_DAILY_MODEL_CALLS`, and
the kernel refuses to boot on the old name (`src/retiredAdminEnv.ts`). In
`@idaria/plugin-api`: `ctx.adminSession`, `AdminJob*` / `adminJobs@1`, `AdminDirectSend*` /
`adminDirectSend@1`, `AdminAuditEntry`, `AdminClearedFieldEntry`; manifests that still name
`audience: operator` or the old service ids are refused by name
(`src/plugins/retiredAdminManifestNames.ts`). The admin UI has to follow in the same release.

**Migration 0160** (`middleware/migrations/0160_admin_names.sql`, core series): renames
`operator_direct_sends` to `admin_direct_sends` with its indexes, and rewrites
`model_work_runs.context_kind` (`admin_job`), `conversation_room_access.how` (`admin`),
`privacy_field_candidates.decision_basis` (`admin_override`) and `agent_triggers.pause_reason`
(`admin`) together with their CHECK constraints. Outside the database the kernel moves the
stored names itself: `installed.json` before bootstrap (`origin`, and
`ai_disclosure_operator_note`, whose text is kept), the per-user UI preferences file on first
use, and the avatar path in stored web chats in the chat store's one-time sweep.

**Frozen, on purpose:** the MCP OAuth callback path `/api/v1/operator/mcp-oauth/callback`
(registered at third-party authorization servers), the keys `operatorClearedFields` and
`operator_setting` of the signed privacy receipt, and the key `operator` of the instance's
shared MCP token. Rows of `admin_audit` and of workflow run steps are not rewritten.
`test/adminFrozenNames.test.ts` pins each of these; `test/adminVocabularyGuard.test.ts` keeps
the former word out of `middleware/src`, `middleware/packages` and `middleware/test`.

`AGENTS.md`, `CONTRIBUTING.md`, the handoff and the other living docs follow the wording; ADRs,
the area specs and `docs/terminology.md` are updated separately. Upgrade notes:
`docs/upgrading.md`, "the administrator is `admin` in code, routes and stored values".

### Chore — shipped runtime no longer names byte5 outside credits (2026-12-10)

Customer instances showed byte5 where it does not belong: LLM prompt examples (fact extractor,
plugin builder, conductor builder with a real employee name), the default developer name of
generated Teams app packages (`byte5` → `idaria`), the SEO analyst's default user agent
(`byte5-seo-bot/0.1` → `idaria-seo-bot/0.1`) and playbook, the diagram tool's logo hint, the
orchestrator identity-text examples, the entity registry descriptions ("byte5 employee"), the
Docker build banner pointing at byte5's own Fly deploy, npm package descriptions ("byte5
Harness"), the plugin boilerplate, and comments in shipped source that described byte5's tenant,
brand or private plugin repo. Kept on purpose: credits (LICENSE, copyright, manifest
`authors`, CITATION), the upstream repository and GHCR image names that updates and issue
reporting depend on, `de.byte5.*` plugin ids (stored state, unaffected per ADR-0362), the
`@byte5/*` legacy-scope handling in the builder, and applied migrations. The operator UI now
lives in `byte5ai/idaria-admin` (ADR-0364); its byte5 references are not part of this change.
Comments added on main since (people-lookup and identity-guard examples that used a real
employee's name, a comment naming byte5's instance) are neutralized the same way.

### Changed — AGENTS.md reads cleanly for current models (2026-12-10)

`AGENTS.md` loads into every agent session, and some of its wording had outlived its purpose. The heading and opening sentence state the rules without "Mandatory Reading" and "nicht optional": current models follow plain instructions, and emphatic phrasing makes them over-apply a rule. The entry-order rule no longer demands reading `docs/middleware-agent-handoff.md` in full before any code change. The file is about 1 MB, so the rule now asks for its headings as a table of contents and the sections that concern the task. The skill row points at the skill's own `SKILL.md`, because the repo has no root `skills/` folder. The #584 and audio-source lines say what holds now instead of when it was decided. The "Stand 2026-05-17" footer is gone: git history dates the file, and the footer contradicted rules added since. No rule changes in substance.

### ADR 0450, 0452 and 0427 accepted

ADR 0450 (the model gateway's state is module-private and its setters are boot handles; #2757) and ADR 0452 (a channel route runs only with a session, unless its path is the kernel's or the operator's to open; #2761) move from Proposed to Accepted after their implementation landed on main. ADR 0427 (plugins read the turn's id, unattended mark and tool call through the `turnContext@1` facade) moves to Accepted as well: the facade landed in #2600 (issue #2578 closed) and stayed in place through #2694, #2719 and #2721; its partial supersession by ADR 0442 is unchanged. The status lines of ADR 0105 and 0135 now name their partial supersession by ADR 0452, as the index already did.

### Changed — releases are cut by hand by a code owner; a merge needs a code owner's approval (2026-12-09)

`auto-release.yml` no longer runs on every push to `main`. A code owner starts it on `main`
(`gh workflow run auto-release.yml --ref main`); the run refuses anyone not listed in the new
`.github/CODEOWNERS` and any other ref (ADR-0453). Version computation, changelog, images and
SDK publishing are unchanged. A pull request into `main` needs one approval from a code owner,
enforced by the ruleset on `main` (ADR-0454); the local `.hooks/pre-push` guard is removed,
`.hooks/pre-commit` stays. `CONTRIBUTING.md` and `AGENTS.md` describe the new flow, including how
larger features land: one branch, a draft pull request from day one, `main` merged in weekly.

### Docs state what holds: ADRs record decisions, area specs hold the rules (2026-12-09)

ADR 0451: nothing in `docs/` is a proposal or a superseded text; proposals live in pull requests,
issues and discussions. `docs/adr/` keeps the decisions in force, short and without a status, and
a changed decision is edited in place with a "Changes" line. The rules, contracts and defaults that
move with the code live in one spec per area under `docs/areas/`. Every ADR number keeps resolving,
through the same file or `docs/adr/REDIRECTS.md`. Replaces the rule of 2026-11-25 that every topic
gets an ADR.

The migration in this pull request: of 370 records, 74 decisions stay as ADRs of at most 700 words
(31 records merged into them); 257 became numbered rules in 72 area spec files under `docs/areas/`
(18 areas, rule ids like `PRV-12`, each with its source record), 3 no longer hold, and 5 accepted
but unbuilt designs became issues. `docs/adr/REDIRECTS.md` names where each of the 296 removed
numbers went, with a permalink to its last text. Where the code and a record disagreed, the spec
states what the code does and links one of 183 deviation issues (#2772 to #2954). The topic map
moved to `docs/areas/README.md`; AGENTS.md ("ADR-Abgleich"), CLAUDE.md, `docs/README.md` and the PR
template's "ADR check" follow it. `middleware/test/adrIndexGuard.test.ts` now checks the index, the
budgets (ADR 700, spec 4,000 words), that no ADR names a code path or has a status, that every ADR
is linked from a spec, rule-id uniqueness, and that every redirect resolves.

ADRs 0453 (releases cut by hand by a code owner) and 0454 (one long-lived branch, a code owner's approval) arrived from #2749 in the old format and are rewritten to the short one. Their rules are DEP-6 and the new CIP-14. ADRs 0157 and 0158 are edited in place, each with a line under "Changes".

---

## [0.316.1] - 2026-12-10

### Fixed — Kernel checks are stable after load, and routes have no substitute names (#2745, 2026-12-10)

The kernel-built mark (ADR 0447), the boot handle slots and the identity records of a request
(ADR 0449) are kept and read with the functions their modules took when they loaded
(`fixedBuiltins.ts`).

A recorded name is always the signed-in person's: a route that records who did something checks
for them before its first change (`src/auth/signedInUser.ts`) and answers 401 without one. Names
such as `operator`, `unknown` or `admin` no longer stand in for a missing person. Signed-in
operators see no difference. The directory connect routes run from inside their own check, as
ADR 0449 rule 5 asks. The address check of the dev endpoints follows the same rule: it ends the
request with an error when it cannot finish.

No change for plugins, no migration, no SDK version.

### Fixed

- kernel checks are stable after load, no substitute names (#2765)

---

## [0.316.0] - 2026-12-10

### Changed — channel routes run only with a session (2026-12-10)

ADR 0452: routes and routers a channel registers through `core.registerRoute` or
`core.registerRouter` now run only for a request with a verified session. The kernel puts its
session check into every such mount and calls the channel's handler from inside it, inside and
outside `/api`, the same way as for `session` plugin routes (ADR 0449). Without a session a request
reaches a channel route only on a path of the kernel's public path list (the Bot Framework webhook,
the public API chat) or through one of two read-only registrations of named channels on a closed
transition list (`src/channels/channelRouteTransition.ts`) that published plugins use today; a test
pins the list and it only shrinks. A session a kernel gate already verified for the request is not
verified again. A channel registers routes, routers and WebSocket endpoints under its own plugin id
only; another id is refused. The 503 of a deactivated channel no longer names the channel. A channel router on a broad prefix now answers 401 for a request without a
session instead of passing it on. `registerRoute` and `registerRouter` leave with the next major of
`@idaria/channel-sdk`; their `@deprecated` comments come with the 0.4.1 bump (#2747), not with this
change; new channel code
registers through `ctx.routes`. ADR 0135 and ADR 0105 are superseded in part.

### Added

- a channel route runs only with a session (ADR 0452) (#2761)

---

## [0.315.6] - 2026-12-10

### Changed — the model gateway's state is private, its setters are boot handles (2026-12-10)

The mode, the kill switches and the ambient context of the model gateway now live in private
variables of `modelCallMeter.ts` (`@idaria/usage-telemetry`) instead of a process-wide slot
(ADR 0450, #2737). `setModelGatewayMode`, `setModelCallHalts` and `setAmbientExecutionContext`
are no longer exports: each is handed out once, to the kernel's boot, to the mirror of the kill
switches and to the agent runtime's plugin module. The slot providers reach through
`admitModelCall()` stays process-wide. The kernel claims it when it loads, and does not start
when the slot already holds a check that is not its own. Nothing changes for plugins and
providers; no listed Hub package uses the state, the slots or the setters.

### ADR 0448 and 0449 accepted

ADR 0448 (a plugin activation is a revocable lease; #2732, #2746) and ADR 0449 (kernel code reads a request's identity from the kernel's record, and routes behind the session gate run only with it; #2753) move from Proposed to Accepted after their implementation landed on main. ADR 0442 and 0447 were already Accepted.

### Fixed

- model gateway state is private, setters are boot handles (#2757)

---

## [0.315.5] - 2026-12-10

### Changed — Kernel routes read the signed-in identity from a kernel-held record (ADR 0449, 2026-12-09)

The session, Teams SSO and API key gates state what they verified in a record the kernel keeps per
request, and kernel code reads only that record (`sessionOf`, `teamsSsoUserOf`,
`apiKeyPrincipalOf`). Everything mounted behind `requireAuth` runs only for a request with a
verified session, and a `session` or `teams-sso` plugin route answers 401 without its caller. The
two OAuth callbacks are routers of their own, outside the session gate. A web chat turn takes its
user from the session only; the `x-user-id` header is no longer read.

For plugins: `req.session` and `req.teamsSsoUser` have the same content as before. They are
read-only now, and assigning them throws. `req.next` passes an error on or ends the request with a
404; a handler continues with the `next` it was called with.

### Fixed

- kernel routes read the identity from a kernel-held record (#2753)

---

## [0.315.4] - 2026-12-09

### Fixed — further routes answer an unexpected error with its code and a neutral text (#2735, 2026-12-09)

Follow-up to #2734. When a database, store or vault call fails, these routes now answer their
stable code and one of the fixed texts of `answerInternalError`; the cause goes to the server log
under the same code: duplicates, inconsistencies, topics, bulk promotion, profiles (with bundle
import and the per-plugin result of a profile apply), execution, triggers, agents, channels,
default agents, agent builder, chat sessions, model work, skill promotion, agent priorities,
graph lifecycle, the dev graph, routines, credential asks, datasets, CLI backends, plugin builder
(drafts, install, clone, preview with its chat stream), memory promotion and memory purge. The
same holds for a transcription or embedding provider switch that fails outside the provider
itself, the plugin connection check, the update confirmation and the MCP OAuth callback page. The
log line now also names the route, the stack frames and the kind of the underlying error.

Response shapes stay; routes that answered only `error` now also carry `code`. New codes:
`agent_priorities.read_failed`, `agent_priorities.write_failed`, `agent_priorities.delete_failed`,
`graph_lifecycle.read_failed`, `graph_lifecycle.run_failed`, `dev_graph.read_failed`,
`providers.oauth_store_failed` (the provider approved the sign-in, storing the tokens failed; a
refusal by the provider keeps `providers.oauth_poll_failed`), `teams_uninstall_failed` (the
connector's answer when removing an agent from a team or chat) and
`mcp_oauth_registration_failed` (the provider's registration endpoint gave no answer).

Changed statuses:

| Case | Before | Now |
|---|---|---|
| Unexpected failure while a memory purge is previewed or planned | 400 | 500 |
| MCP discovery fails outside the connection itself | 502 | 500 |
| OAuth tokens of an approved provider sign-in cannot be stored | 502 | 500 |
| Manifest preview of an incomplete draft; the message lists the fields | 500 | 422 |
| Install review fails for a reason outside the draft | 422 | 500 |
| Bundle import with a file the profile storage refuses; code and text of the rule | 500 | 400 |
| Promotion of a skill with malformed `requiredCapabilities` | 500 | 409 |
| The connector cannot remove an agent from Teams | 500 | 502 |
| MCP authorization of a server without OAuth / with an unreachable registration endpoint | 500 | 422 / 502 |

Unchanged: typed errors with their own code, provider and connection answers, and what the
operator's own plugin draft reports when it is built or started (without the server path). The
test `routeErrorTextGuard.test.ts` searches `src/routes` for a 5xx answer built from a caught
error and fails on any place outside its list of exceptions, each with a reason. The plugin guides
now say that texts shown to operators carry no secrets, tokens or stored values.

### Fixed

- further routes answer internal errors with a neutral text (#2750)

---

## [0.315.3] - 2026-12-09

### Admin UI: help texts for further neutral failure codes

The admin UI pin moves to idaria-admin `f8f9c6c1` (idaria-admin#94). Nine more failure codes the kernel answers with a fixed text (#2735), among them agent priorities, graph lifecycle, provider sign-in storage, Teams removal and MCP sign-in registration, get a help text in German and English. A failed Teams removal says the agent may still be listed there.

### Fixed

- admin UI shows help texts for further failure codes (#2752)

---

## [0.315.2] - 2026-12-09

### Changed — MCP input replay and the kernel's express app follow ADR 0447 (#2743, #2744, 2026-12-09)

The pending MCP input store and the MCP input replayer answer an orchestrator the kernel built, and
it reads them at each use instead of once when it is built (ADR 0447 rules 3 and 8). The reader is
no longer an export of `@idaria/orchestrator`. This also fixes the input card of an MCP tool after a
normal start: the agents were built before the kernel registered the replayer and stayed without
it until the agent runtime was activated again.

No request or response hands out the kernel's express app or a route object (ADR 0447 rule 5).
`req.app` and `res.app` are a stand-in that answers settings (`get`, `enabled`, `disabled`).
`req.route` has the matched `path` only and is fixed on each request when it enters the app. For
plugins: `req.ip`, `req.query`, `res.json`, `res.sendFile` and the like work as before;
`res.render` fails with an error, and other members of `req.app`, such as `locals`, do not exist.

### Fixed

- MCP input and the express app follow ADR 0447 (#2748)

---

## [0.315.1] - 2026-12-09

### Fixed — a plugin activation the kernel gave up on registers nothing later (2026-12-09)

Each activation of a tool or channel plugin is now a revocable lease (ADR 0448, #2733).
After a rollback, a timeout or a deactivation, every registering call through that
activation's context or channel core API is refused with `ActivationRevokedError`, so a
call that settles late cannot leave a route, service, tool, job, notification handler or
channel-type claim behind, and a retry under the same plugin id keeps what it registered.
A handle a timed-out activation returns late is closed only when no newer activation of the
plugin runs or is active; late failures are logged. With that in place, a channel's
`activate()` has a time bound of 30 s (tool plugins keep 10 s), so a hanging channel no
longer blocks its later activations until restart. A second activation of a tool plugin
joins a running one, as channels already did; `deactivate()` waits for a running
activation and `activate()` for a running deactivation, so a hot swap during an activation
or two overlapping restarts leave one running instance. An uninstall wins over a restart
that overlaps it: while it runs, and once the plugin is gone, no activation starts
(`ActivationNotAllowedError`). A channel's `close()` and closing a plugin's database pool
have 5 s, as a tool plugin's `close()` had, so a hanging one does not block the plugin id.
A dispose handle of an ended activation is a no-op and leaves the retry's tools and jobs.
Notification handlers carry their plugin and go with the rest of its contributions, and
every release step runs on its own so one failing step does not skip the others.

### Fixed

- a revoked plugin activation registers nothing later (#2746)

---

## [0.315.0] - 2026-12-09

### Changed — kernel turn state is written only by holders the kernel built (ADR 0447, #2722, 2026-12-09)

The kernel takes a one-time mark at boot and stamps the holders its own wiring builds; holder
slots of the kernel turn state writers refuse an object without that mark
(`NotKernelBuiltError`, code `holder_not_kernel_built`, plus a folded audit log line). The bundled
agent runtime gets the mark as the bundled-only service `kernelBuiltMark`. The CLI tool call
binding is read only while the kernel's turn record agrees with the turn it was bound in (or,
for a binding made outside an agent turn, while no turn is open). The MCP grant policy graph, the
access scope answers, the plugin egress guard and the pending MCP input store are set through
boot handles; their resets and the model gateway reset are no longer exported. A guard test
checks the import graph of the built kernel. ADR 0447 and ADR 0442 are accepted; ADR 0447
rule 5 partially supersedes ADR 0409 rule 1, its identity change follows separately.

### Docs — ADR 0447 (proposed): only holders the kernel built write kernel turn state (#2722, 2026-12-09)

ADR 0447 records the follow-up of ADR 0442 rule 14: the kernel marks the holders it built
(orchestrator, fast-lane wrapper, tool dispatch service, CLI runtime, verifier service and the
other exported holders) and a
writer of kernel turn state acts only for a marked holder. The MCP grant policy, test resets
of decision state and the pending MCP input store become boot handles, the CLI tool call
binding answers only when the kernel's turn record agrees, and the boot-handle test reads the
import graph from emitted JavaScript. Status `Proposed`; no code change. ADR 0442 gets a status pointer, as does ADR 0409 (rule 1, identity of CLI and fast-lane turns).

### Added

- only kernel-built holders write kernel turn state (ADR 0447) (#2726)

---

## [0.314.4] - 2026-12-09

### Admin UI: help texts for the neutral failure codes

The admin UI pin moves to idaria-admin `89c58cda` (idaria-admin#93). Eight failure codes the kernel now answers with a fixed text (#2734) get a help text in German and English, write failures say that a change may be only partly saved, and the update screen shows a failed history load on its own instead of hiding it.

### Fixed

- admin UI help texts for neutral failure codes (#2742)

---

## [0.314.3] - 2026-12-09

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

### Fixed

- admin routes answer an unexpected error with a code and a neutral text (#2734)

---

## [0.314.2] - 2026-12-09

### Fixed — a failed channel activation releases what it registered (2026-12-09)

When a channel plugin's `activate()` throws after it registered something, the channel
registry now rolls back as the tool runtime does: its channel-type claims, its
`/operator/channels` directory entry, providers, routes, services, tools and jobs are
released. Before, they stayed until a later deactivation, so the type stayed taken and a
retry met its own leftovers ("duplicate provider"). A failure while claiming the declared
public paths after `activate()` releases the same set and closes the handle. A second
`activate()` of the same channel while one is running joins it instead of starting another,
so a rollback never touches a live instance. Not covered: a notification handler a channel
registered for its type (`ctx.notifications`), which has no owner record yet.

Known limit: a channel's `activate()` has no time bound yet. If it never settles, later
activations of the same channel wait for it until the next restart. This fails closed: the
channel stays down rather than running in an undefined state. A safe bound needs a
revocable activation context first (#2733).

### Fixed

- a failed channel activation releases what it registered (#2732)

---

## [0.314.1] - 2026-12-09

### Kept object key prefixes: per plugin, effective prefix, neutral refusal (#2727)

Follow-up to ADR 0446. The user purge (ADR 0426) now judges each collected object key only against its own plugin's current prefix and the prefixes recorded for that plugin (`planObjectKeysPerPlugin` in `pluginDataObjects.ts`); the prefixes of different plugins are no longer pooled into one list. The Teams recorder keeps the effective prefix: the setup field or, when unset, `TEAMS_ATTACHMENT_KEY_PREFIX`, at the uninstall, when a config change replaces it, and at boot (best effort), so a later restart with another environment prefix keeps the old one for the purges. A Teams uninstall with a configured database therefore always writes that row; without the database pool it is refused (503), also when the setup field is unset. `FileInstalledRegistry.register()` over an existing entry passes the config change guard like `updateConfig` and `updateVersion`. A refusal of that guard is `ConfigChangeRefusedError` (`installedRegistry.ts`): the routes `PATCH /installed/:id/config`, `PATCH /installed/:id/audit-mode`, `PATCH /installed/:id/secrets` and `PATCH /admin/settings` answer it as `install.write_failed` (503) with a neutral text; the cause stays in the server log. `PATCH /installed/:id/secrets` writes the config before the vault, so a refused change leaves the secrets as they were; a failed audit or vault write after the config write restores the previous config and answers `runtime.vault_write_failed` with a neutral text. Known partial states: a vault delete that fails after the secrets were set keeps the new secrets, and a concurrent config change between the write and the restore is overwritten by the restore. A refusal on a package re-upload keeps the generic upload error with the same neutral text. The #2707 review of `generatedObjects` (per-caller facade) and `turnReceiptStore` (bundled-only) found both covered by #2711; no code change.

### ADR 0442 accepted

ADR 0442 (kernel turn state lives in module-private stores, unattended work is the kernel's own mark, and only a boot handle opens the Conductor action scope; #2694, #2715, #2721) moves from Proposed to Accepted after its implementation landed on main.

### Fixed

- kept prefixes per plugin, neutral config refusal (#2728)

---

## [0.314.0] - 2026-12-09

### Plugin-facing kernel services bind to the caller (ADR 0446)

`tigrisStore`, `channelDirectoryRegistry`, `uiRouteCatalog` and `canvasOutputRegistry` reach a
plugin as a facade minted per calling plugin, and `conductorAwaitResolver@2` replaces the first
major. The object store serves a plugin only its own key space (`plugins/<encoded id>/`, for
`@idaria/channel-teams` its attachment prefix: setup field `teams_attachment_key_prefix`, else
`TEAMS_ATTACHMENT_KEY_PREFIX`; the uninstall and user purges read the same source). Migration
0150 (`plugin_kept_object_key_prefixes`): a prefix of that setup field that stops being current
(field changed, plugin uninstalled) is recorded, and the plugin data purge (ADR 0425) and the user
purge (ADR 0426) read it next to the current one; a change or uninstall whose record fails is
refused. A prefix with an empty, `.` or `..` segment, a backslash or a control character names no
key space. A channel
plugin registers a directory only for a channel type it holds, and the kernel drops its entries on
deactivation. The UI route catalogue and the canvas lookup are read-only (`list`, `has`). An
approval answered in a chat names the channel user; the kernel resolves the person through the
account link or the directory, and only for an await of the plugin's own channel type.
**Breaking for the Teams channel:** `conductorAwaitResolver@1` is no longer registered; approval
cards answer that the Conductor is not available until `@idaria/channel-teams` is updated to the
version that uses `@2`. Kernel and plugin ship together. A refused call throws
`PluginServiceRefusedError` and logs a `[security-audit]` line. A configured Teams prefix that
overlaps `plugins/`, `web-chat/`, `documents/` or `default/` names no key space, also for the
plugin-data deletion. No manifest may take the kernel's caller id `@idaria/core`;
the Builder linter also refuses the ids of bundled modules as a draft id, and a Builder preview
runs under its own caller id (`builder-preview:<draft id>`). A role that lists one person under two addresses (mail and UPN) counts both as
answered when that person approves. `@idaria/plugin-api` 1.139.0 and
`@idaria/channel-sdk` 0.4.0; `idaria-channel-teams` 0.58.0 is the first plugin on `conductorAwaitResolver@2`.

### Added

- plugin-facing kernel services bind to the caller (ADR 0446) (#2720)

---

## [0.313.13] - 2026-12-09

### Fixed — restored backfill turns stay out of recall (#2724, 2026-12-09)

The opt-in startup backfill (`BACKFILL_AT_STARTUP=1`, `graphBackfill.ts`) now restores a turn
missing from the graph as continuity only: tail-only, without entity anchors, and `unprotected`
(ADR 0097). A session transcript does not record whose turn it was (`owners`, `userId`), whether
a Privacy Shield guarded it, or (before #2612) whether the agent's automatic memory was on, so a
restored turn has no known origin. Tail-only (the existing `TurnIngest.tailOnly` contract, ADR
0428) keeps it out of every turn search, the graph walk, `query_knowledge_graph`, promotion and
embedding. The turn stays in the record under the transcript's bare scope, which no live agent
reads as its context tail, so purge and the memory view still reach it. A turn the graph already
holds is still left as stored (#2692). The same applies to the offline rebuild
`scripts/backfill-from-memory-dir.ts`: it restores continuity, not recall material. The boot run
no longer declares the `embeddings` effect. The backfill's read of stored turns is pinned to
session scopes and turn ids by a test.

### Fixed

- restored backfill turns stay out of recall (#2725)

---

## [0.313.12] - 2026-12-09

### Fixed — the startup backfill keeps a stored turn as stored (#2692, 2026-12-09)

The opt-in startup backfill (`BACKFILL_AT_STARTUP=1`, `graphBackfill.ts`) no longer replays a
turn the graph already holds. The session transcript lacks what the live turn recorded
(`owners`, `userId`, the `unprotected` provenance, a withheld answer, and in transcripts from
before #2612 the tail-only mark). A replay over a stored turn re-wrote `tailOnly` to `false`,
the answer text (undoing a withholding) and the capture verdict, so a stored tail-only turn came
back as recall material with entity anchors. A live turn of an agent is stored under
`<agent>::<scope>`, the transcript under the bare scope, so the replay also wrote a second,
reduced copy under the bare scope, which the default agent recalls. The backfill now reads the
stored turns of every conversation once (`listSessions`, `getSession`, ids only) and skips a
transcript turn when any scope of the same conversation, bare or agent-qualified, holds a turn
at the same time; the log line counts them as `existing=N`. Residual: with
`IDARIA_INJECTIVE_SCOPE_KEYS=1` a lossy scope's graph key differs from its directory name, so
such a turn is not recognised as stored.

A turn missing from the graph is still restored, now stored `unprotected` (ADR 0097: unknown
provenance counts as unprotected): the transcript holds restored real values (#1534) and does
not say whether a shield guarded the turn, so a recall under a shield leaves it out.

### Fixed

- startup backfill keeps a stored turn as stored (#2723)

---

## [0.313.11] - 2026-12-09

### Fixed — the remaining writers of kernel turn state are boot handles (2026-12-09)

Follow-up of ADR 0442 rule 12 (#2716), recorded as rule 14 of the ADR 0442 addendum.

- **Boot handles instead of package exports.** The writers of the agent-turn record, the
  acting agent, the stated run audience, the web session's account, the channel attestation,
  the seeded trigger discretion, the routed sender, the dispatch caller, the answer record
  gate, the MCP connect-prompt recorder, the per-server MCP sets, the plugin sandbox scope,
  the upload-ingest runners, the tool access authority, the MCP input replayer and the
  dataset key fallback are no longer exports of the `@idaria/orchestrator` index. Each opens
  through an installer with one named slot per holder (`consumerHandles`,
  `packages/harness-orchestrator/src/bootHandles.ts`); the holder takes its slot when its
  module loads, a second take throws. The kernel's holders load statically with
  `src/index.ts`, which also closes each installer's `kernel` slot (`closeKernelSlots`,
  `src/platform/bootHandles.ts`) and takes the three single setters. The test seam
  `resetSharedMcpInputWiring` is gone; the replayer's handle unwires with `undefined`.
  An exported holder still writes what its caller hands it (ADR 0442 rule 14, accepted
  residual, follow-up #2722).
- **Tool call context from the record.** `currentToolCallContext()` reads the in-process
  turn's tool call context from the kernel's agent-turn record instead of the turn scope's
  copy.
- **Tests.** `test/_helpers/kernelBootHandles.ts` (`dist`) and `kernelBootHandlesSrc.ts`
  (`src`) take the `kernel` slots and export the writers under their former names;
  `test/kernelStateBootHandles.test.ts` asserts that every slot is taken after boot.

No migration, no new ENV variable, no plugin-api or channel-sdk change: the removed names were
kernel-internal exports of `@idaria/orchestrator`, not part of the plugin contract.

### Fixed

- remaining kernel state writers are one-time boot handles (#2721)

---

## [0.313.10] - 2026-12-09

### Fixed — the account list pages in a stable order (#2712, 2026-12-09)

`GET /admin/users` orders by `created_at ASC, id ASC`. Accounts created in the same instant
(a bulk import) no longer swap places between pages, so no account shows twice or is skipped.

### Changed — comments on the turnContext kind gate cite ADR 0446 (#2718, 2026-12-09)

The comments in `pluginContext.ts` and `readOnlyTurnContext.ts` that justify the kind gate of
`turnContext` now name ADR 0446 rule 4, where the rule is written. No behaviour change.

### Fixed

- stable account list order, turnContext gate cites ADR 0446 (#2719)

---

## [0.313.9] - 2026-12-09

### Fixed — kernel state writers are one-time boot handles; an old message no longer makes an engine turn attended (2026-12-09)

Follow-ups of ADR 0442 (#2696, #2697, #2698), recorded as an addendum to ADR 0442 (rules 11–13).

- **Remaining global slots (#2696).** The CLI profile directory and the archetype registry
  are module state of `@idaria/orchestrator` instead of `Symbol.for` slots on `globalThis`;
  their writers are boot handles (`installCliProfile`, `installArchetypeRegistry`) the
  kernel takes when `src/index.ts` loads. The model gateway records the wrappers it made in a
  module `WeakSet` instead of a property marker, so only this module decides that a service
  is already gated.
- **Boot handles instead of package exports (#2697).** The router's lookup setters
  (`installRouterLookups`), the engine-turn opener (`installEngineTurns`, handed to the
  `agentTurn` service), the consultation opener (`installConsultationRuns`, handed to the
  consultation broker) and the CLI tool call binder (`installToolCallContext`, taken by the
  CLI runtime when it loads) open once; a second install throws. The package index no
  longer exports `setRoleMembership`, `setPrincipalRoles`, `setRoomAccess`,
  `setTeamRoomAccess`, `runAsEngineTurn`, `runWithToolCallContext`, `runAsConsultation`,
  `setCliProfileDir` or `registerArchetype`; the readers stay. Kernel wiring imports the
  installers through `src/platform/bootHandles.ts`.
- **Attended bound (#2698).** An engine turn counts as attended only when the inbound event it
  answers was stored at most ten minutes earlier (`ATTENDED_INBOUND_EVENT_MS`). An older event
  still names the caller, but the turn runs as unattended work (no parked MCP sign-in or input
  request, no team-lead consultation, no interactive tools); it is not refused. Such a turn,
  and one without an inbound event, now also carries `mcpUnattended` on its turn scope, so the
  subscription-CLI backend parks nothing either.

No migration, no new ENV variable, no plugin-api change: the removed names were kernel-internal
exports of `@idaria/orchestrator`, not part of the plugin contract.

### Docs — ADR 0446: plugin-facing services bind to the caller (2026-12-09)

ADR 0446 (accepted, owner decision of 2026-12-09) records the rule for a kernel service that a plugin outside the
image may resolve: it has an SDK contract, reaches a plugin as a facade with exactly that
contract (ADR 0408), and whatever a member acts on is bound to the calling plugin by the
kernel. It sets the contracts of five services under that rule: `tigrisStore@1` (one key space
per plugin), `conductorAwaitResolver` (channel plugins only; a second major in which the kernel
derives the responder, and the first major retired with the kernel release that brings it), `channelDirectoryRegistry@1` (register and remove only the directory
of a channel type the caller holds), and the read-only `uiRouteCatalog@1` and
`canvasOutputRegistry@1`. The record names the migration: a minor bump of `@idaria/plugin-api`
and of `@idaria/channel-sdk`; attachments, channel directories, the Teams hub and the canvas
tools keep working without a plugin release; the `@idaria/channel-teams` version that answers
approvals through the second major ships with the kernel release as one package; follow-up
releases move the plugins to the SDK contracts. No code changes in this entry; the
implementation follows in its own pull request. Follow-up of #2707.

### ADR 0444 and 0445 accepted

ADR 0444 (a kernel service without a plugin contract is bundled-only, #2709) and ADR 0445 (only bundled modules provide or replace a kernel service name, #2711) move from Proposed to Accepted after both landed on main.

### Fixed

- kernel state writers are one-time boot handles (#2696-#2698) (#2715)

---

## [0.313.8] - 2026-12-09

### Fixed — kernel service names are the kernel's to provide and replace (#2707, ADR 0445) (2026-12-09)

A plugin that is not bundled may no longer `provide` or `replace` a service name the kernel
registers, also before the kernel has registered it during boot. The names are listed in
`KERNEL_PUBLISHED_SERVICE_NAMES` (`middleware/src/platform/kernelServiceNames.ts`), together
with the `subAgent:` names `ctx.subAgent` resolves agents by; the new test
`kernelServiceNames.test.ts` parses every `.provide` call in `middleware/src/` and fails when
the set and the call sites disagree. `provide` and `replace`
judge a versioned key (`name@2`) by its capability name, as `get` does, and a `replace` names
the major the manifest declares; the registry refuses a plugin a versioned key of a name the
kernel decorates (ADR 0408). `turnReceiptStore` joins the bundled-only set (ADR 0444); the
bundled agent runtime keeps writing receipts. `generatedObjects@1` reaches a plugin as a facade
with exactly `record` and `registerDeleter`, bound to the plugin's own id as producer (ADR
0408); the kernel keeps the full registry. No published plugin is affected: none provides a
kernel name or replaces a service outside this repository, and the bundled office and diagram
modules record under their own ids.

### Fixed

- kernel service names are the kernel's to provide and replace (#2711)

---

## [0.313.7] - 2026-12-09

### Admin UI: the user list shows every account

The admin UI pin moves to idaria-admin `0d531e54` (idaria-admin#75, closes idaria-admin#67). The users, access and system screens page through `GET /admin/users` instead of reading only its first 100 accounts, so newer accounts can be seen, disabled and deleted again.

### Fixed

- admin UI lists every account, not the oldest 100 (#2713)

---

## [0.313.6] - 2026-12-09

### Admin UI: install confirmations and refusals have help texts

The admin UI pin moves to idaria-admin `35adcc9a` (idaria-admin#92). The error help catalog gains German and English texts for `install.archetype_confirmation_required`, `install.system_module_confirmation_required`, `install.persona_declared`, `install.retired_kind` and `runtime.provider_key_in_kernel_scope`, shown when the install dialog cannot ask or the confirmation was already given.

### Fixed

- admin UI shows help texts for install confirmations (#2710)

---

## [0.313.5] - 2026-12-09

### Fixed — kernel stores without a plugin contract are bundled-only (#2705, ADR 0444) (2026-12-09)

`configStore`, the agent store, is now bundled-only (`BUNDLED_ONLY_SERVICE_NAMES`): only a
module the image ships resolves, replaces or publishes it, whatever another plugin's manifest
declares. The bundled `@idaria/orchestrator` keeps publishing it and the bundled
`@idaria/orchestrator-extras` keeps reading it. ADR 0444 makes this the rule for every kernel
service without a plugin contract; the same set now also holds `agentIdentityStore`,
`agentTeamsIdentityStore`, `agentTeamsInstallStore`, `teamsDelegatedTokenStore`,
`teamsDelegatedSignInService`, `teamsProvisioningJobRunner`, `teamsProvisioningEventStore`,
`teamsAppPackageAssetLoader`, `installedPluginConfigReader`, `audienceGrants`,
`attachmentBindings`, `conductorChannelBindings`, `conductorEventRouter`, `turnHookRegistry`,
`eventCatalogRegistry`, `llmProviderCatalog` and `humanNames`. No plugin outside this
repository declares one of them; their readers are bundled. Further kernel services are
reviewed in #2707.

### Fixed

- kernel stores without a plugin contract are bundled-only (#2709)

---

## [0.313.4] - 2026-12-09

### Fast-lane hand-off keeps an over-long JSON result valid, declared person fields stay masked (#2704)

When the fast lane missed after its tool call had run, `fastLaneCallOf` cut an output over
12,000 characters mid-text. The cut JSON was no longer valid, so the Privacy Shield interned the
replayed `tool_result` as one free-text value and the tool's declared `piiFields` (for example
`records[].partner_id[1]` of `odoo_query`) matched nothing. The hand-off now shortens by whole
records, like integration-odoo 0.9.2 (#38). JSON that fits once compacted passes whole. An array
of records keeps its leading records. An envelope (one array of records beside what the shield's
envelope also accepts: scalars, Odoo pairs, empty lists) keeps its head and leading records, and
gets `truncated: true` and, if it states a numeric `count`, the number kept; both are envelope
metadata keys of the shield, never a column. Anything else over the limit (text that is not JSON,
JSON of another shape, a head or first record that alone exceeds the limit) is omitted and
replaced by a data-free kernel note (fail closed); an `Error:` output keeps its prefix so the
round stays flagged as failed. The note after the replayed result tells the agent when the result
was omitted. The limit (ADR 0265) is unchanged. Test: `middleware/test/fastLaneHandoffPii.test.ts`.

### Fixed

- fast-lane hand-off shortens JSON by whole records (#2704) (#2708)

---

## [0.313.3] - 2026-12-09

### Admin UI: an install asks before it adopts kept plugin data

The admin UI pin moves to idaria-admin `aab0ea20` (idaria-admin#91). An install or reinstall that the kernel stops with `install.kept_data` (ADR 0441, #2699) shows what kept memory, kernel rows and files the plugin would adopt and offers to adopt them or to delete them first.

### Fixed

- admin UI asks before an install adopts kept plugin data (#2706)

---

## [0.313.2] - 2026-12-09

### Consultation broker split, one silence re-check for both turn loops (#2514)

No behaviour change. `middleware/src/consultation/consultationBroker.ts` was above the 800-line
limit: the team rules of ADR-0387/0431 (lead → member snapshot, whether a turn may treat a
colleague as its own team, the member's starting labels, `readThroughTeam`,
`LEAD_READS_MEMBER_ANSWER`, `TEAM_CONSULTATION_TERMS`) moved to `teamConsultation.ts`, the
broker's texts to `consultationTexts.ts`, the registry readings to `consultRegistry.ts`. The broker
re-exports what moved, so importers are unchanged. In `orchestrator.ts` the silence re-check after
a readable team contribution, duplicated in the buffered and the streamed turn loop, is one step
(`silenceRecheckStep`) both call; a test runs each case through both loops and compares.

### Conductor: an ended run's content leaves after the workflow's retention (ADR 0443, #2641)

A finished conductor run kept its context, typed results, error texts, human-step texts and answers and its label sets without end; ADR 0417 and ADR 0438 had accepted "no retention period". A new sweep (`runContentRetention.ts`, at start and every 6 h, bounded batches) blanks them at `ended_at + graph.retention.personalDataDays` of the run's workflow version (1–365, default 90, the knob of ADR 0417): run `context` → `{}`, run and step error texts, step results and error details, labels → NULL, await texts → '', answers → JSON null. Status, times, trigger kind and source (ids only), error codes, the step list and the await skeleton stay, so run history, incidents and workflow chains keep their targets. Running and waiting runs are never touched; a completed or failed run whose workflow follow-ups are not evaluated yet waits until they are (at most 2 days). Conductor migration **0022** (`0022_run_content_retention.sql`) adds `conductor_runs.content_removed_at` and a partial index; the run API returns it as `contentRemovedAt`, so the operator UI can say the content was removed instead of showing an empty run.

### Conductor: a late failure of a run parallel to the resolving run reopens the incident (#2701)

`resolve` closes a workflow incident only for a clean run that started after the last failure (ADR 0419), but `recordFailure` compared a new failure with the incident's `resolved_at`, the end of the resolving run. A run that ran in parallel and failed after the resolving run had started, but was reported only after the resolution, was swallowed. `recordFailure` now compares with the resolving run's `started_at` (via `resolved_by_run_id`; `resolved_at` stands in when that run row is gone), the same point `resolve` uses. A pg test covers overlapping runs.

### Changed

- split consultation broker, one silence re-check step (#2703)

### Fixed

- conductor run-content retention, late failure reopens incident (#2702)

---

## [0.313.1] - 2026-12-09

### Fixed — ADR 0428: the last automatic memory writers follow the per-agent switch (2026-12-09)

The three residuals ADR 0428 listed now honour `agents.auto_memory`, read live and fail closed:

- **Scratch reaper (#2610):** the scratch promotion batch job reads the agent's switch before a
  run and again right before each promotion, through the kernel's `ConfigStore.readAutoMemory`
  (`configStore`, resolved per read; the extras read `agents` nowhere themselves); off (or unreadable), the agent's aged `memory`-tool notes stay notes — not scored, not
  promoted, not dropped — and nothing of that agent is due.
- **Plan step summaries (#2611):** the kernel's bounded `knowledgeGraph@1` keeps a step's
  `resultSummary` result text only while the turn's agent's switch reads on; otherwise the step
  keeps the tool name (`<tool>:`) and its status. A plan write outside an agent turn keeps no
  result text either. The plan runner and plugin-api are unchanged.
- **Startup backfill (#2612):** a session transcript block now carries `<!-- tail-only -->` for a
  turn the graph held tail-only (switch off, or a scoped tool read under ADR 0424 §10), and
  `BACKFILL_AT_STARTUP=1` replays such turns tail-only, without entities. The mark sits under the block's heading, so an answer containing
  a `---` rule cannot split it off. Transcripts written before this change carry no mark: a
  backfill replays their turns as normal turns, also ones the graph held tail-only, and makes
  them recallable again — keep `BACKFILL_AT_STARTUP` off on an instance with such turns.

### Fixed

- memory switch reaches reaper, plan steps and backfill (#2691)

---

## [0.313.0] - 2026-12-09

### A reinstall asks before it adopts kept memory, kernel rows and files (#2650, ADR 0441)

ADR 0425 keeps a plugin's data on uninstall, and the first SQL grant of a reinstall asks before it adopts kept tables. Kept memory trees, rows in the plugin's own kernel tables (channel-teams `teams_attachments`, `teams_conversation_refs`; dev-platform `dev_*`) and the object-store files behind them were adopted without a question. `POST /api/v1/install/plugins/:id` now checks for them after the other install gates and before it creates the job: with kept data it answers `409 install.kept_data` and `details.kept_data` (`memory_trees` with path and kind, `kernel_tables` with name and row count, `object_files`; never contents). Sending the request again with `adopt_kept_data: true` installs over the data and records `after.adopted_kept_data` in the `plugin.install` audit row; deleting the data first under plugin data (ADR 0425 D2) is the other way. Configure checks again before it registers the plugin and cancels a job that did not adopt. The check is bounded (memory by existence only, counts under a short timeout, 10 s budget) and fails closed with `503 install.kept_data_unreadable`. A profile apply skips such a plugin with `skipped[].reason: 'kept_data'`. SQL relations and an archetype schema stay with the SQL-grant question. ADR 0441 supersedes ADR 0425 D4 in part. No migration, no new environment variable, `@idaria/plugin-api` unchanged; the admin UI follows in byte5ai/idaria-admin.

### Added

- a reinstall asks before it adopts kept data (ADR 0441) (#2699)

---

## [0.312.2] - 2026-12-09

### Changed — kernel turn state in module-private stores, Conductor action scope behind a boot handle (2026-12-09)

Hardening of the kernel's turn state (#2602, #2603, #2662, #2663; #2601 open):

- **Module-private stores:** the engine-turn scope, the tool-call context of the subscription-CLI
  path, the consultation run, the routed sender, the live-turn list with its origin and turn
  stores, the router's room, team-room and role lookups and the plugin egress guard state no
  longer sit under `Symbol.for` keys on `globalThis`. `processWideStore` is gone. The kernel loads
  `@idaria/orchestrator` once; a second copy gets stores of its own that grant nothing. Tests that
  combine kernel modules with these stores import `@idaria/orchestrator/dist/…`.
- **Unattended mark on the kernel's record:** routine runs, trigger firings, Conductor agent steps
  and engine turns without an inbound event run as unattended work (`runAsUnattendedWork`). The
  agent turn opened inside records the mark, and `turnContext@1.isUnattended()` reads that record
  and the store, not the turn scope. Engine turns without an inbound event (a timer, a phase
  change) are now unattended (ADR 0442): an MCP sign-in or input request there ends as a typed
  refusal, no team-lead consultation starts from it, and its tool list drops `ask_user_choice` and
  `suggest_follow_ups`.
- **Conductor action scope:** only the handle `installConductorActionScope()` returns opens a
  scope. The kernel takes it when `src/index.ts` loads and passes it to the run executor
  (`wireConductor` → `RealStepEffectsDeps.conductorActions`); a second install throws.
- **Workflow-step turn scope (ADR 0438):** `runAsWorkflowStep` is gone. The scope opens only
  through the handle `installWorkflowStepTurns()` returns, taken at boot like the action scope
  and passed as `RealStepEffectsDeps.workflowStepTurns`; the package index exports only the
  readers. Without the handle a labelled run's agent step fails before its turn starts.
- **`turnContext@1` bridge (#2601):** unchanged. Its readers move in a follow-up: the facade
  answers no turn in a handler started through `ctx.tools.invoke`, where the knowledge graph bus,
  diagrams and the transcription quota still need the turn the scope names.

### `@idaria/verifier` no longer exports `createGraphLookupTool` (#2545)

The kernel copy of the sub-agent tool factory (reshaped by #2579 a day earlier) `createGraphLookupTool` (`middleware/packages/harness-verifier/src/graphLookupTool.ts`) and its test are removed. No kernel code used it; its only consumer, `idaria-integration-odoo`, ships its own copy since 0.9.0 (it builds without a core checkout, ADR 0405), and no `byte5ai/idaria*` repository imports it from `@idaria/verifier` any more. idaria.byte5.net runs integration-odoo 0.9.0. An instance that still runs integration-odoo 0.8.x or older must update that plugin to 0.9.0 or later before taking this kernel: the old versions resolve the factory from the host and fail to load without it.

### Fixed

- kernel turn state in module-private stores (ADR 0442) (#2694)

---

## [0.312.1] - 2026-12-09

### Web-chat turns name the signed-in person to tools (#2593)

A web-chat turn now carries the signed-in account as `origin.speaker` (`kind: 'idaria-user'`, the account's idaria user id). The speaker includes the session's display name when there is one, so a tool gets `NativeToolCallContext.callerUserRef` with `displayName`, as Teams turns already provide. A plugin that records for whom it acted (ADR-0421, ADR-0429) can then use the person's name. A profile name that is an e-mail address, the login id or empty is left out, and the plugin uses a neutral phrase instead, never the id. The caller principal is unchanged.

### Changed — `agentToolInvoker@1` is retired (#2508, ADR-0393, ADR-0366) (2026-12-07)

The kernel half of the canvas' deterministic actions checked a tool against the instance
default agent. Since ADR-0366 that agent holds the base modules only, so no deterministic
action ran through it, and `hasStream` was always `false`. ADR-0393 gives system modules the
supported path, `ctx.tools.invoke(name, input, { agentId })`, checked against the agent the
action runs for. The service is no longer published, and its name is reserved
(`RETIRED_KERNEL_SERVICE_NAMES` in `pluginServiceGrants.ts`): `ctx.services.provide` refuses it
for every plugin, so `ui-orchestrator` versions before 0.6.2, which still fall back to it, get
`undefined` and never another plugin's implementation. The Conductor's action steps keep their
own call through `platform/pluginToolInvoker.ts`. A facilitator cannot be the instance default
(route `archetype_not_default`, trigger `agent_default_entries_not_facilitator`, archetype fixed
at creation), so the service never answered by a facilitator's rule. Upgrade note in
`docs/upgrading.md`. No migration, no new environment variable.

### Fixed

- web-chat turns name the signed-in person to tools (#2595)

---

## [0.312.0] - 2026-12-09

### A conductor run carries a discretion label set (ADR 0438)

A workflow run now holds one discretion label set, and each step's contribution is stored
(conductor migration 0021: `discretion_labels` on `conductor_runs` and `conductor_run_steps`,
`run_id`/`step_id` on `discretion_flow_audit`, `conductor_label_reader_purges` for the user purge). Runs started before the migration keep the
previous rules. Labels come from the triggering conversation, the starting agent's turn, what an
agent step's turn read and what an action step read; a `say`, an action step's write, a webhook
subscription's context and a human step's message are checked against them, and a refusal is the
new run error `discretion_refused`. The check before an agent step starts in audit mode
(`CONDUCTOR_AGENT_EGRESS_MODE=audit`, switch to `enforce` later). A `workflow` trigger's `pass`
may now read an agent step's result; the follow-up run inherits the source's labels when a value
resolved. The user purge removes the user from stored run labels.

### Added

- a conductor run carries a discretion label set (ADR 0438) (#2689)

---

## [0.311.1] - 2026-12-09

### Fixed — ADR 0433: uploads stay from the model also outside an agent's chat turns (2026-12-09)

The rest of part 3a of ADR 0433. An agent with `upload_ingest: off` now keeps the files people
send from every model also where its work does not pass its chat agent, and the kernel's nets
around it are in place:

- **Public MCP endpoint:** a call runs under the bound agent's decision (an agent that exposes
  no decision runs as `off`, also for routines and channel routing), so `transcribe_recording`
  and every kernel reader of uploads refuse there as in the agent's turns.
- **Routines:** a routine's direct `runTurn` decides like the chat agent: the instruction, the
  upload rules of the prompt cut, readers refuse.
- **Name net:** the names of a turn's withheld files (whole words, any case, also JSON-escaped,
  URL-encoded and NFC/NFD) become `[file #n]`, names of earlier files `turnUploads@1` handed a
  plugin on the turn become `[file]`, in that turn's tool results and in the readable text of a thrown tool error
  (in-process loop, helpers, CLI loopback, public MCP).
- **`render_diagram`:** the brand-asset key check refuses on such a turn, also a key bound to
  the room before the setting was switched off; the diagram renders without the logo instead of
  asking for a new upload.
- **Channel adapters:** `ChannelResolveResult.uploadIngest()` in `@idaria/channel-sdk` 0.3.33 states the
  routed agent's setting (read when called, `off` on a failing read); a channel that derives text
  from a file asks it first.
- **Template export:** `upload_ingest: off` travels in an exported agent template and in the
  template prefill (a missing value exports as `off`, as a turn reads it); `on` is left out.
- **Block:** an `off` turn cuts every `[attachments-info]` block, not only the last; the builder
  keeps a file name with a line break on one line.
- **Verifier:** the correction hint points at the placeholder lines instead of the
  `[attachments-info]` block, and the replay detector reads a placeholder as a file that came in.

Open: the channel-teams copy of the block builder, the Builder (operator UI) and workforce plans
applying a template's `upload_ingest`.

### Fixed

- uploads stay from the model outside chat turns (ADR 0433) (#2690)

---

## [0.311.0] - 2026-12-09

### Admin UI: upload ingest switch, conductor-only tools, update confirmation

The admin UI pin moves to idaria-admin `8551db18` (idaria-admin#90). An agent's model tab switches whether its model reads files people send (ADR 0433); assigning a plugin that requires that off offers to switch it and says why. The manifest panel and the install step name capabilities that run only as a workflow step (ADR 0423). The update dialog explains the reasons `adds_turn_uploads` and `removes_conductor_only` with the tools and the agents that gain them, and a plugin stopped with `update_confirmation_required` offers "Confirm update" for the waiting version.

### Added

- admin UI upload ingest switch and conductor-only update confirmation (admin#90) (#2688)

---

## [0.310.0] - 2026-12-09

### Added — a plugin can require that its files stay from the model (ADR 0433) (2026-12-08)

`permissions.turn_uploads.requires_upload_ingest_off: true` (`@idaria/plugin-api` 1.138.0): such a
plugin reads uploads through `turnUploads@1` only in turns of an agent with `upload_ingest: off`.
Otherwise `read` and `release` answer the new reason `model_ingest_on` (decided with the value the
turn recorded when its message arrived, before `not_found`) and `list` is empty, so an agent
switched back to `on` stops passing receipts on instead of sending them to a model as well. A
value that is not a boolean drops the declaration; a version that drops the requirement needs the
update confirmation (`adds_turn_uploads`).

### Docs — ADR 0440: personnel data in Odoo is reached only behind `hr.records` (2026-12-08)

New record, status Accepted: [ADR-0440](adr/REDIRECTS.md#0440).
It states the rule of `@idaria/integration-odoo` that ADR 0424 and ADR 0439 rely on. HR records
and payroll from Odoo are served by `@idaria/agent-odoo-hr` behind `hr.records` and by nothing
else: not by the integration's generic read tools, the accounting or CRM toolkit, the entity
sync, or `odoo.client` for other plugins and the kernel. The accounting scope leaves out payroll
accounts and journals (operator configuration per instance, recognition by name in addition,
a notice while no codes are set), the journal entries on them with lines and payments, private
employee contacts (Odoo 16 and older), payments to and from employees (entries in bank and cash
journals that name an employee's work contact), timesheet lines that name an employee and totals
Odoo computes over all journal items. Requests are accepted only in known, checked forms and are
refused otherwise; countries, states and currencies stay readable. The record names the
accepted limits. No code changes; `docs/security-architecture.md`
§5b-1a gains the operator-facing paragraph.

### ADR 0438 proposed: a conductor run carries a discretion label set

Docs only. ADR 0438 (status `Proposed`) recommends one label set per conductor run, in the
shape of ADR 0019: agent steps, plugin and MCP actions, channel events and agent-started runs
add labels, each agent step's turn starts with the run's set, and `say` posts, human steps,
write actions, `webhook.post`, outbound webhooks with context and steps of other agents are
checked against it. A follow-up run (ADR 0435) inherits the set when `pass` carries a value, and
`pass` may then name an agent step's result. It names the need for a conductor migration and
lists eight open decisions for the owner. No code changes.

### Added

- a plugin can require upload_ingest off (ADR 0433) (#2673)

---

## [0.309.1] - 2026-12-08

### Fixed — plugin data: a shorter foreign prefix no longer hides a plugin's own table (#2682)

`place()` in `middleware/src/platform/pluginDataAttribution.ts` listed a relation as
`unattributed` whenever it also lay under the `plg_` prefix of any other known, uninstalled id,
even when the plugin's own applied migration creates it. ADR 0425 D1 attributes such a name by
evidence, and ADR 0426 D1 gives a name to the longest matching prefix: a shorter one never takes
it. The check now uses `prefixClaimantsOf`, so only a longer (or the same folded) prefix of
another known id keeps an evidence-backed name include-only. Effect on the purge's reach: a
table like `plg_acme_tool_x_votes`, created by `@acme/tool-x`'s applied migration, no other
catalog plugin claiming it and `@acme/tool` known but not installed, is now attributed and
dropped by `@acme/tool-x`'s plugin data purge instead of kept unless included. An installed
shorter-prefix plugin still makes it `contested` (`installed_prefix`); another catalog plugin's
migration or declaration still makes it `contested` (`claimed`).

### Fixed

- a shorter foreign prefix keeps a plugin's own table attributed (#2684)

---

## [0.309.0] - 2026-12-08

### Changed — the verifier checks HR claims only for people who hold the HR scope (ADR 0424, ADR 0439)

The verifier re-reads HR records (leave, expenses, employees) only through the HR plugin's tool
`odoo_hr_execute`, which is registered with the access scope `hr.records`, and only through the
handler the tool registry hands out, so each read passes the same check as the agent's own call:
every reader of the checked turn holds the scope (administrators included), or in a run no
person's message started the run's originator does. The verifier runs after the agent turn ended;
the orchestrator keeps, per pass, whom its tool calls were for and its label state
(`takeVerificationContext`, with its turn id, agent and clock); each HR read of a pass's
verification, a correction retry included, runs under that pass's own, the rest of the
verification does not. A read marks the pass with the scope label, and a later pass of the same request (a correction retry) starts with it. The
verifier reads HR records only when the checked agent holds the HR tool itself. Without the tool,
the scope or a known pass, HR claims stay unverified; no other path reads them. A contradiction
that rests on an HR read keeps its value and detail in the verdict only: `verifier_contradictions`
stores neither the claim text nor the claimed or found value for it. Every other model is read as
before. Directory data in the knowledge graph (`hr.employee` and `hr.department` nodes: name, work
e-mail and phone, position, department; ADR 0300) is not `hr.records` and is read as before.

### ADRs 0426, 0435, 0436 and 0437 accepted

ADR 0426 (user purge reaches plugin data, #2665/#2677), ADR 0435 (workflow starts when another run ends, #2668), ADR 0436 (plugin memory files keep turn labels, #2655) and ADR 0437 (main lands via REST squash merge, #2657) move from Proposed to Accepted now that their implementations are on main.

### Operator UI: plugin tables in the user-purge preview

`admin-ui.json` now pins `byte5ai/idaria-admin` at `a5b54ce5` (idaria-admin#89). The user-purge preview and result list every plugin table with its state (reached, unreachable with the kernel's reason, undeclared, declaration pending), and `plugin_data_busy` and `plugin_data_purge_failed` get readable messages (ADR 0426).

### Added

- verifier reads HR data only with the turn's access scope (ADR 0439) (#2678)

---

## [0.308.0] - 2026-12-08

### Added — builder specs declare access scopes for tools and pages (ADR 0424)

A builder spec declares access scopes in `permissions.access_scopes` (`id`, `label`, `reason`,
the kernel's grammar and limits, read with the kernel's own `parseAccessScopesDeclaration`) and
names them on `tools[].access_scope`, `external_reads[].access_scope` and
`ui_routes[].access_scope`. `lint_spec` and codegen refuse a declaration the kernel would not
read, a scope that is not declared, a scope declared twice, and a page whose `data_binding` tool
has a scope the page does not carry. Codegen
writes the declaration to the manifest and raises `compat.core` to `>=1.135.0 <2.0`. A generated
plugin registers a scoped tool with `accessScope` (from the codegen-managed `accessScopes.ts`, never
from slot code) and refuses its activation when that map names a tool the toolkit lacks. It guards
a scoped page, in the browser and in the Teams tab, with `ctx.accessScopes.routeCallerHolds` on
every request (`403 access.scope_required` otherwise), and a page runs only tools of its own
scope or none; on a host without `ctx.accessScopes` it registers neither. The boilerplate's type mirror gains
`accessScopes`, `RouteRegisterOptions.scope` and `ToolRegistrationOptions.accessScope`. The builder
prompt explains the fields and uses `res.partner` instead of an HR model in its `odoo.client`
example. In a plugin with access scopes, codegen refuses a slot that registers a tool or route
itself (`slot_registers_unscoped`). The builder preview checks no access scopes, so it registers
neither scoped tools nor scoped pages; they appear in the installed plugin.

### Operator UI: workflow trigger designer, plugin-data codes, session texts

`admin-ui.json` now pins `byte5ai/idaria-admin` at `22b71255` (idaria-admin#84, #86, #87). The workflow designer offers the `workflow` trigger of ADR 0435, with sources, outcomes, filter and scalar `pass` fields. It shows readable messages for the new publish and incident codes and links a run to its source and follow-up runs. The plugin-data pages name the ADR 0425/0426 codes and show per table the evidence, the claimant and contested state. The session-expired dialog and the login hint describe the fixed four-hour sign-in window instead of inactivity.

### Added

- builder specs declare access scopes for tools and pages (ADR 0424) (#2679)

---

## [0.307.0] - 2026-12-08

### Changed — the user purge and the plugin data purge share their evidence (ADR 0426 K5, 2026-12-08)

ADR 0426 and ADR 0425 now read each other. A table a plugin names in its stored person-data
declaration (`plugin_person_data_declarations`, withdrawn rows included while the table
exists) is evidence (e) of ADR 0425's attribution: under the plugin's own prefix it is
attributed (`evidence: "declaration"`) and dropped by `DELETE /api/v1/admin/runtime/plugin-data/:id`;
outside every prefix it is `named_outside_prefix` and goes only when the operator includes it
by name. It is contested when another plugin's migration or declaration names it, when it lies
under an installed plugin's prefix, or when only the declaration names it under the longer
prefix of another known id (`foreign_prefix`). This closes ADR 0425's residual for tables a
plugin creates at runtime (integration-notion's `notion_pages`) once the plugin declares them.
Plugins with a stored declaration count as known ids; a failed read of the declarations marks
the inventory `known_ids_incomplete`, and the purge is refused (503) rather than run on a
partial claim map.

The plugin data purge deletes the plugin's declaration rows in its transaction, after its
audit row. The inventory carries `person_data_declarations` (preview and the audit row's
`before`), the result and the follow-up audit row `person_data_declarations_deleted`. The
preview token's canonical form moved to `v: 3`; a token issued before the update fails with
`409 plugin_data.inventory_changed` and needs a new preview.

The user purge's `plugin_data_undeclared` warning now also counts tables outside every prefix
that a plugin's applied migrations create and its declaration does not cover (channel-teams'
`teams_question_cards`), from ADR 0425's migration scan (`buildEvidenceIndex`, cached per file)
and ledger read. Its plugin layer now takes ADR 0425's namespace lock keys
(`pluginNamespaceLockKey`) and uses ADR 0425's object-store rules (`pluginDataObjects.ts`)
instead of its own copies; no behaviour change. ADR 0426 D4 notes that the user purge is the
one path that holds several plugins' namespace locks, always in plugin-id order. No migration,
no plugin-api change.

Review follow-up: the longest prefix owns a name in both purges — a declared
`plg_acme_tool_x_votes` of `@acme/tool-x` is no longer contested because `@acme/tool` is known
(a longer or the same folded prefix still contests). The user purge contests a declared
shared-schema table that another catalog package's migration files create, and — outside the
declaring plugin's prefix — also when the catalog scan failed or another package's migrations
cannot be read. D6 reads each ledger in its own savepoint under a 500 ms `lock_timeout`; a
ledger it cannot read (lock, timeout, dropped table) and a catalog scan that fails no longer fail
the erasure, they are named (`plugin_ledger_unreadable`, `plugin_evidence_unavailable`; preview
`ledgerUnreadable`, `evidenceUnavailable`; audit `pluginLedgerUnreadable`,
`pluginEvidenceUnavailable`). ADR 0425 side: includable entries carry `evidence` (`migration`,
`ledger`, `declaration` or `null`) in the preview, the audit row and the digest; the declaration
count is taken inside the inventory's transaction with the DELETE's predicate
(`public.plugin_person_data_declarations`); a plugin whose newest declaration is still pending in
the lazy store is refused with `409 plugin_data.declarations_pending`; `GET /plugin-data` lists a
plugin whose only leftover is its declarations, with `person_data_declarations`. Declared tables
now count as existing data for the first SQL grant (`409 runtime.sql_existing_data`) and for the
install hint (`hasLeftoverSqlData`).

### Fixed — publish-sdk skips a version npm already has (2026-12-08)

When two pull requests bumped an SDK shortly after each other, both release runs tried to publish the same version and the second failed with npm E409 ("Cannot publish over previously staged version"), turning `main` red although the package was on npm (seen with `@idaria/channel-sdk` 0.3.32). `sdk-packages.mjs publish` already checked `npm view` before and after the publish; it now also treats an E409 answer to the publish itself as "already on npm", logs `<pkg>@<version> already on npm, skipping` and continues. Every other publish error still fails the job (ADR 0405).

### Added

- link the user purge with plugin data deletion (ADR 0426 K5) (#2677)

---

## [0.306.0] - 2026-12-08

### Changed — conductor catches up lost workflow follow-ups (#2669) (2026-12-08)

A `workflow` trigger (ADR 0435) now starts its follow-up exactly once. In version 1 an
evaluation was lost when the process died between a run's terminal commit and the
`notifyRunEnded` hook. Now the router claims the source run before it evaluates and marks it
done afterwards. `startWorkflowTriggerReconcile` evaluates every minute what is owed: runs that
ended `completed`/`failed` in the last 24 hours, not marked done, with no claim or one older
than 5 minutes. A follow-up's `triggerSource` carries `targetWorkflowId`. A unique index on
(`sourceRunId`, `targetWorkflowId`) backs the lookup under the advisory lock, so an evaluation
that runs again starts only the missing targets. Each run end now reads its targets in one
query (`workflowStore.listWorkflowTriggerTargets`) instead of `list()` plus one `getVersion`
per workflow.

**Conductor migration `0020_workflow_trigger_reconcile`:** columns
`conductor_runs.follow_ups_claimed_at` and `follow_ups_evaluated_at`. Runs that had already
ended are backfilled as evaluated, so the first pass after deploy re-evaluates nothing. Indexes:
`conductor_runs_follow_ups_owed_idx`, the unique `conductor_runs_workflow_follow_up_uniq`, and
`conductor_runs_workflow_rate_idx` on (`sourceWorkflowId`, `started_at`), all partial. It
rebuilds the partial indexes of 0004, 0007 and 0014 without the `is_dry_run` predicate
(#2640), and `runStore.ts` and `webhookSubscriptionStore.ts` no longer name the column. The
column itself stays one more release: the updater's rollback does not undo migrations
(ADR 0156), and the previous image still filters on it. ADR 0435 is amended (version 2). No new
environment variable, no plugin-api change.

### Added

- conductor reconciles lost workflow follow-ups (#2669) (#2674)

---

## [0.305.2] - 2026-12-08

### Fixed

- `idaria-dev seed` creates the groups `vertrieb`, `buchhaltung` and `it` (ADR 0424) that Mira, Jonas and Otto name in their availability, with fictional members and the local admin. Before, `role:<key>` matched no `conductor_roles` row and reached nobody. Script only (`scripts/dev-env/seed-roles.mjs`), idempotent (#2656).

### Fixed

- idaria-dev seed creates the role groups its agents name (#2672)

---

## [0.305.1] - 2026-12-08

### Fixed — one allow-list rule for every sign-in provider (#2653, #2647) (2026-12-08)

The session gate (`evaluateSessionToken`, so `requireAuth`, `ctx.operatorAuth`, the channel
WebSocket upgrade and `POST /renew`) applied `ADMIN_ALLOWED_EMAILS` only to `entra` sessions.
It now gates every provider but `local` through one helper, `passesAllowList`
(`auth/whitelist.ts`), so a sign-in provider added later fails closed with 403
`auth.not_whitelisted` until its people are on the list. The tool-access authority
(`accessScopes/toolAuthority.ts`) judges an account's standing with the same helper, and the OIDC callback applies it before it
writes a `users` row or mints a session. A refused OIDC callback answers with its code only
(`auth.unknown_user`, …); the provider's message goes to the server log. Nothing
changes for today's providers (`local`, `entra`). `middleware/.env.example` now says what a
disable does to the sign-in device cookie: it suspends the cookie, and a re-enable without a
password reset lets it count again; a password reset ends it (as `docs/security-architecture.md`
§10m already described).

### Fixed

- one allow-list for every sign-in provider (#2670)

---

## [0.305.0] - 2026-12-08

### Added — the user purge reaches plugin data through declared person tables (ADR 0426) (2026-12-08)

A plugin now lists every table it owns in `permissions.sql.tables` and, per table, the columns
that hold a person key (`column`, optional `json_path`, an identity `form`: `idaria_user_id`,
`account_id`, `channel_identity`, `channel_user_id`, `aad_object_id`, `principal`,
`routing_principal`, `email`) and what a user purge does to a matching row: `delete`, or
`anonymize` with `set` (`null`, `{ value }` or `pseudonym`); `person: none` marks a table without
person data. Per-person files in its own memory trees go under `permissions.memory.person_paths`
(`pairings/dm/{channel_user_id}.json`). plugin-api 1.137.0 adds the types and the one reader
(`parseSqlTablesDeclaration`, `parsePersonPathsDeclaration`); a kernel before it ignores both keys.
A malformed declaration, tables declared by a plugin that neither declares `permissions.sql` nor
owns its database (`sql_not_declared`), a kernel table, a name under another plugin's `plg_`
prefix (also a longer one that starts with its own), a keyed ledger or a path outside the
plugin's own trees fails the activation with the activation code `person_data_invalid` (readiness, admin UI). A
declaration written before the kernel's database is bound is kept and written on the store's
first call with one, before any purge reads; a kept write that fails is retried on the next call
and named by the purge (`plugin_data_declarations_pending`). Both runtimes store the declaration after the plugin's migrations
and before `activate()` in `plugin_person_data_declarations` (migration
`0149_plugin_person_data_declarations`): the version activated last wins per table, a table a
newer version drops keeps its last declaration with `withdrawn_since`, rows survive the uninstall.
The kernel declares `teams_attachments` (delete, by the sender's AAD object id, with the attachment
files behind `storage_key`), `teams_conversation_refs` (delete, `ref.user.aadObjectId`) and the
`dev_*` actor columns (anonymise; session `sub` or turn user id) itself. The user purge
(`/api/v1/admin/memory/purge`, axis `user`) runs this plugin layer first, in one transaction under
each plugin's namespace and ledger locks: the preview returns `pluginData` (rows per plugin and
table, files, memory paths), a failing statement rolls the layer back and stops the purge with
`500 plugin_data_purge_failed` and nothing deleted, a plugin lock held elsewhere answers
`409 plugin_data_busy`; tables in a plugin's own schema (ADR 0166) run as its migration role;
attachment files go after the commit (only
under `TEAMS_ATTACHMENT_KEY_PREFIX`, none a kernel row still references). Values are bound
parameters, jsonb paths bound `text[]`, identifiers from the catalog; the run's pseudonym is
stored nowhere. New warnings `plugin_data_undeclared`, `plugin_data_unreachable` (a table two
plugins claim with person keys — `person: none` claims nothing —, missing column, `set_too_long`,
`set_unique_conflict`, `unique_check_failed`, `sql_not_declared`, `json_column_without_path`,
`array_column`, …), `plugin_free_text_not_searched`, `plugin_files_left` (a count, never the
keys), `plugin_count_failed` (a count of the preview failed; plugin, table, SQLSTATE class),
`plugin_data_declarations_pending` (a declaration not stored yet; the purge still runs); the audit row's
`planned`/`deleted_detail` carry the plugin counts. No new environment variable. Not yet: the
admin UI section, the declaration as ADR 0425 attribution evidence (after #2648), and the
declarations in the Hub plugins.

### Added

- the user purge reaches plugin data (ADR 0426) (#2665)

---

## [0.304.2] - 2026-12-08

### Fixed — a web chat turn's reader is its account for access-scope checks (ADR 0424)

A scoped tool in a web chat now runs for an administrator account without a binding, as ADR 0424
§4/§5 states ("web chat: the account, always"). Since v0.302.0 (up to v0.304.1) the reader of a web
chat turn was named by the session's User-Cluster id (`idaria_user_id`), which names no `users`
row: the kernel found no account, treated the administrator as an ordinary person and refused the
call. The web chat routes (`/api/chat`, `/api/chat/stream`) now state the account the session was
minted for (claim `uid`, `users.id`), bound to the session's cluster id, in a kernel-only context
(`runAsWebSessionAccount`); the turn's reader takes the account from there, and only for the turn
whose user id is that cluster id. A session without a `uid` or a cluster id states none: the
reader is named by their principal only and is no administrator (fail closed).

Routines and triggers created in a web chat take the same account as their originator. Ones
created in a web chat on v0.302.0 to v0.304.1 stored the cluster id as originator; such an
originator resolves to no account, so their runs hold **no** scope at all, neither through
administrator status nor through bindings, until the routine or trigger is created again. An
operator finds them with `SELECT id, name FROM routines r WHERE r.originator ? 'accountUserId' AND
NOT EXISTS (SELECT 1 FROM users u WHERE u.id::text = r.originator->>'accountUserId')` (and the same
over `agent_triggers`). Workflow publishers and API key owners were already recorded by `users.id`;
the workflow publisher now reads it through the same helper (`sessionAccountIdOf`).

### Fixed

- web chat turns resolve the account for access-scope admin checks (#2671)

---

## [0.304.1] - 2026-12-08

### Fixed — a team lead reads the member's server-rendered answer (#2598, ADR-0432) (2026-12-08)

When a team member answered through the Privacy Shield render (`v4_render_answer`), the lead's
model got only the closing line the member's model wrote after the render ("the values are in
the table above"), never the table or the sentence with the values that the person saw. The
built-in privacy guard (0.17.0) now reports the render's model view with every rendered answer
(`PrivacyRenderedAnswer.modelText`, plugin-api 1.136.0): the same answer with `safe-cleartext`
cells as rendered and every `sensitive-masked` cell as `[masked]`. A consultation run hands that
model view to the broker as its readable wording; the surrogate check and the lead's detectors of
ADR-0387 run over it as before. A rendered failure or a shield without the field keeps the closing
line. Outside a team the same text is the `redacted` view: the consulting agent and the people of
that conversation now see the masked table instead of the closing line. A member on the
subscription CLI is unchanged. No migration, no new environment variable.

### Fixed

- a team lead reads the member's server-rendered answer (#2613)

---

## [0.304.0] - 2026-12-08

### Added — an agent can keep uploads from its model (`upload_ingest`, ADR 0433) (2026-12-08)

A per-agent setting `upload_ingest` (`on` by default, migration 0143 `agents.upload_ingest`) with
the operator route `GET/PUT /api/v1/operator/agents/:slug/upload-ingest` (revision resource
`upload_ingest`, audited). A turn decides once when its message arrives. With `off` the model
request carries no content, name, key or link of a file a person sent: the `[attachments-info]`
block is removed (message and earlier turns), inline and URL-only files are dropped, one
`[file received: #n, type, size]` line stands for each file, the ingest binds stored uploads
without reading, extracting, transcribing or importing them and marks the binding
`withheld_from_models` (migration 0143), which every model reader refuses for every agent.
`read_attachment` and `transcribe_recording` are neither offered nor run, the model is told it
cannot see files, the two prompt rules about the block are left out, and the run trace counts the
withheld files. The block builder, its removal and the placeholder live in `@idaria/channel-sdk`
(`attachmentsInfoBlock`, `stripAttachmentsInfoBlock`, `uploadPlaceholderLines`). Without a
database there is no setting and nothing changes. Follow-ups of the same ADR: tool servers
outside a turn, the name net for tool results, the setting in the adapter's agent resolution,
template export, `requires_upload_ingest_off` in `turnUploads@1`. `@idaria/channel-sdk` 0.3.32.

### Added

- an agent can keep uploads from its model (ADR 0433) (#2664)

---

## [0.303.0] - 2026-12-08

### Conductor — a workflow starts when another workflow's run ends; `channel` and `agent` triggers are refused (ADR 0435, #2638) (2026-12-08)

A graph could declare the trigger kinds `channel`, `agent` and `workflow`, pass validation, be
published and never run. The `workflow` trigger now works: a run of a library workflow that ends
`completed` or `failed` starts every enabled library workflow whose active version declares
`{ kind: 'workflow', sourceWorkflows: [...] }` naming its slug, with optional `outcomes`
(default `completed`; `cancelled` starts nothing), `filter` and `pass` (at most 10 fields, scalars
only, never agent output or the transcript). The follow-up's context is exactly
`{ sourceRun, input? }` — ids, status, error code and category, never the source's context or
error message — and it runs as `triggerKind: 'workflow'` with nothing inherited. Version 1 is at
most once without a migration: the start's transaction takes `pg_advisory_xact_lock` on
(source run, target) and looks for a follow-up with that `triggerSource.sourceRunId`; an
evaluation lost to a process kill between the commit and the hook is not caught up. Bounds: no
cycle, depth 3, 60 starts per rolling hour per (source, target); a hit opens an incident on the
target (`trigger_cycle`, `trigger_chain_too_deep`, `trigger_rate_limited`, category `workflow`).
A chain that began with a message to a bot keeps that origin and runs only the addressed agent's
steps at every hop (ADR 0028/0127). The publish check refuses unknown, own and `eph-` slugs,
`pass` paths into a source's agent step and cycles (`workflow_trigger_cycle`) and warns on chains
longer than 3 (`workflow_trigger_chain_long`). **Behaviour change:** a new version with a
`channel` or `agent` trigger is refused with `unsupported_trigger_kind` (publish, templates,
builder `set_trigger`); stored versions stay readable. `@idaria/conductor-core`:
`DeclaredTriggerKind` (`TriggerKind` kept as deprecated alias), the trigger fields above and
`KnownRefs.workflowSlugs`; the kernel's run kind is now `RunTriggerKind`. No migration, no
plugin-api change. The Designer form for the new trigger follows in `idaria-admin`.

### Added

- a workflow starts when another workflow's run ends (ADR 0435) (#2668)

---

## [0.302.0] - 2026-12-08

### Added — the kernel checks access scopes on tool calls (ADR 0424, part 2) (2026-12-08)

A tool registered with `accessScope` now runs only for people who hold the scope, and what it
returned keeps the scope. `ctx.accessScopes` is published (the one feature test, plugin-api
1.135.0).

- **One call site:** the tool registry stores only a checking wrapper for a scoped tool, so the
  model's tool loop, the subscription-CLI loopback, the public tool server, `ctx.tools.invoke`,
  workflow actions and trigger data actions all run the check. A refusal is a fixed sentence as
  the tool result; the reason goes to the server log.
- **Whom a call is for:** the kernel records it when it opens an agent turn (web account,
  one-to-one sender, every member of a complete roster read again per call, the asking turn's
  readers for a consulted agent) or an entry point states its run: a routine (`schedule`), a
  trigger fired by time (`trigger`), a workflow (`workflow`), an API key (`api_key`). An
  unattended run holds a scope only when its originator does now; originators are recorded at
  creation (`routines.originator`, `agent_triggers.originator`, the workflow version's
  `published_by`, the key's account id). A trigger fired by an event has no originator yet and
  runs no scoped tool. Each unattended use writes `access_scope.unattended_use` first; without
  an audit store the call is refused.
- **Teams administrators in turns:** `TurnOrigin.entraTenantId` (`@idaria/channel-sdk` 0.3.31),
  accepted from `teams` origins only. Until the Teams channel states it, a participant is never
  an administrator in a turn.
- **Results keep the scope:** an `access_scope` discretion label joins the turn. Answers and
  consultations reach only recipients who hold the scope (an unattended run's own destination
  excepted); with the label in the turn, every plugin and MCP tool call is an egress and passes
  only into a tool of the declaring plugin registered with the same scope; an orphaned label
  reaches administrators only; a scoped turn is stored in the knowledge graph as session
  continuity only, and a routine delivery that carried scoped data is never reused as
  conversation context (ADR-0279; `routine_runs.access_scoped`, web marker `accessScoped`).
  Scoped tools are refused inside workflow runs until a run's state carries labels. A canvas
  refresh re-runs tools through the check; the stored canvas tree is the canvas channel
  plugin's own storage, which the kernel does not label.
- **Kernel records only:** the audience of a call and the check that decides it are no longer
  kept under a global key; the public tool server states an API-key run itself; every trigger creator states the
  originator (kernel jobs none), the originator columns accept only an object or NULL, and a
  revoked or expired key originates nothing, nor does an account that no longer stands or a
  Teams person the directory no longer lists as active. A workflow run is driven outside the
  agent turn it was started from. A group conversation is never read by one person,
  and Entra ids count only in their GUID form. Whether a written turn is session continuity only
  is decided from the state of the turn being written, and no fact extraction learns from a
  scoped turn. An uploaded plugin that is not a channel
  gets the `turnContext` service read-only (no `run*`, no label state) — a control against
  honest over-reach under ADR-0411, not a boundary against plugin code.
- **Consent view without a database:** the grants view says `access_scopes_unavailable: true` when
  no bindings can be kept (no database), so the panel locks editing instead of offering a save
  that answers 503 `runtime.access_scopes_unavailable`.

Migrations: core **0147** (`agent_triggers.originator`), routines **0014**
(`routines.originator`, `routine_runs.access_scoped`). `@idaria/plugin-api` 1.135.0 (no type change), `@idaria/channel-sdk`
0.3.31 (additive). No new environment variable.

### Added

- kernel checks access scopes on tool calls (ADR 0424) (#2617)

---

## [0.301.0] - 2026-12-08

### Added — a dropped `conductor_only` flag waits for the operator on every path (ADR 0423) (2026-12-08)

The installed entry now records the `conductor_only` tools of the version an operator last ran
or confirmed (`conductor_only_tools` in `installed.json`). A version that declares fewer is not
activated: the activation is blocked with the new code `update_confirmation_required`, whichever
path changed the version (bundled reconcile at boot, an inactive or errored plugin). `POST
/api/v1/admin/runtime/installed/:id/confirm-update` records the new declaration, clears the
block and reactivates; it takes the version the operator saw (`{ "to_version": … }`, 409
`runtime.version_mismatch` otherwise, `runtime.nothing_to_confirm` when nothing waits), writes
the admin audit `plugin.conductor_only_removed`, keeps an inactive plugin inactive and answers
502 `runtime.reactivate_failed` when the restart fails. The check runs in the tool and the channel
runtime before the package is loaded. Upload and Hub
install keep asking in the ingest (`removes_conductor_only`); confirming there records the new
declaration, so the activation after the swap starts. Entries written before this have no record
and are not compared. The operator UI shows the code as an activation error; a confirm button is
an idaria-admin follow-up.

### Added

- a dropped conductor_only flag waits for the operator (#2667)

---

## [0.300.0] - 2026-12-08

### Workflow result labels can carry several languages (ADR 0434)

Labels in a typed workflow action result (`workflowActionResult@1`: `summary[].label`,
`fields[].label`, `link.label`) may now be a locale map `{ en, de, … }` instead of a plain string
(plugin-api 1.132.0, ADR 0434 amending ADR 0417), so the run view can show a plugin's count
names in the reader's language once the operator UI resolves them (idaria-admin follow-up and pin
bump, which land before any plugin sends a map). A plain string stays valid. The kernel checks the map (required
`en`, language-tag keys of at most language, script and region, at most 16 locales, 120 characters per locale), rebuilds it from its
entries and stores it unchanged; an invalid map fails the step like any invalid result, and the
recorded problem never repeats a key or a label.

### Added

- workflow result labels can be localized text (ADR 0434) (#2631)

---

## [0.299.0] - 2026-12-08

### Added — `turnUploads@1`: a plugin tool reads the bound uploads of its turn (ADR-0415) (2026-12-08)

The kernel now publishes the service the contract of #2567 describes. A plugin that declares
`permissions.turn_uploads` (`media_types`, `max_bytes` up to 25 MiB) reads, inside an open
agent turn that answers a person in a channel and whose agent holds the plugin, the bytes of
that person's uploads in that conversation: the ones of the current message, or ones sent in
answer to a message the plugin delivered through the agent (`operatorDirectSend@1`, same channel
conversation), or within the operator's window. Never an upload from before the plugin's
assignment, a released one or one past a retention; everything else is `not_found`, decided
before size and type. The reach comes from the kernel's record of the turn
(`AgentTurnIdentity.uploadTurn`), never from the plugin-visible scope. Reads and releases write
an audit row (`turn_upload_audit`, no file name); the hourly sweep releases plugin-read uploads
14 days after the first read and, when the operator sets `chat_upload_retention_days`
(`platform_settings`, 1–365, unset by default), every bound upload after that many days. The
window is `turn_upload_window_minutes` (0–1440, default 0). Released uploads are unreadable for
`read_attachment` too, at once (the binding store applies both retentions on every read, not
only the sweep). The user purge counts and deletes a person's bindings and audit rows
(`turnUploadCount` / `turnUploadsDeleted`). A version that newly declares `turn_uploads` or
widens it needs the update confirmation (`adds_turn_uploads`). Upload facts are recorded only for
a turn the kernel attested for its room and channel user: the dispatcher's, or one a channel
plugin states for its own channel through `chatAgent@1`; any other plugin's turn runs with the
attestation cleared. `NativeToolCallContext.replyToMessageId`
is now filled. Migration `0148_turn_uploads` adds the upload facts to
`attachment_scope_bindings` and creates `turn_upload_audit`. No new ENV variable.

### Changed — brand assets and URL reads follow the conversation binding (ADR-0178) (2026-12-08)

`render_diagram` (`@idaria/diagrams` 0.2.7) reads a brand-asset key only when the kernel's
`attachmentKeyCheck` confirms it as an upload of the current conversation (the room the kernel
recorded for the open turn); without the kernel check it reads none. A logo kept in
`/memories/_brand/` therefore renders only in the chat it was uploaded in; elsewhere the tool asks
for the logo to be sent there (prompt rule 13 says so). The attachment reader's `readByUrl` no longer fetches URLs of the
instance's own object store or non-HTTP URLs, so a signed link copied from another chat reads
nothing past the binding.

### Fixed — security review of `turnUploads@1` (ADR-0415) (2026-12-08)

A failed object delete after a release no longer leaves the file in the store for good: migration
`0148_turn_uploads` adds `object_deleted_at`, and the hourly sweep deletes the objects of released
bindings again until it is set. `release` and `list` reach only uploads of a type the plugin
declared within its size limit. `readByUrl` follows redirects by hand and refuses a hop into the
own object store or to an internal host. A channel plugin attests a turn through `chatAgent@1` only
when the scope names its own channel. The two upload settings are cached for a minute; the
14-day read retention comes from one constant in TypeScript and SQL. HEIC photos whose `ftyp` box
names the generic brand `mif1` with `heic` as compatible brand are recognised as HEIC. The
attestation of a person turn lives in a module-private store (not under a global `Symbol.for`
key a plugin could enter), and the reach query takes the live agent's id from the kernel's
registry instead of reading `agents`.

### Added

- turnUploads@1 reads a turn's bound uploads (ADR 0415) (#2649)

---

## [0.298.2] - 2026-12-08

### Fixed — plugin memory files keep the turn's discretion labels (#2637) (2026-12-08)

A plugin that wrote through `memoryStore@1` or `ctx.memory` stored the file without the
discretion labels of the turn it ran in, and reading it added nothing to the reading turn,
while the kernel's own memory notes, processes, memorables and trigger seeds carry them
(spec 2042 §5.11, ADR-0019). Both plugin paths now go through the same `LabelledMemoryStore`
layer as the agents' notes (subject `memory_file`, keyed by the physical path), below the
path check of ADR-0044/ADR-0256: a write in a turn with discretion state keeps the turn's
labels, naming the turn's agent (the plugin where no agent turn runs); a read adds the
file's labels to the turn, so a note written in one room is not answered into a room that
may not know it. Refused paths record nothing; the tree owner records stay unlabelled.
Without the kernel's `discretion` service a plugin reads and changes no memory file inside
a turn with discretion state (fail closed).

**Behaviour change for plugins (ADR 0436):** outside a turn (jobs, `/p/` routes,
`activate`) a plugin that is not bundled is refused a file that keeps labels
(`LabelledMemoryOutsideTurnError`, a `MemoryPathError`, code `memory.labelled_outside_turn`);
a bundled module reads it and the read is logged. The channel state tree `pairings`
(Telegram) keeps no labels, and no file moves between it and a labelled tree. `discretion`
is now bundled-only (`BUNDLED_ONLY_SERVICE_NAMES`): no other plugin reads or replaces the
label store. `@idaria/fast-path` loads its answer cache and learned plans in `activate`, so
the first triage turn after a restart does not take the labels of every room. Listings and
existence checks stay unlabelled, as in the kernel's layer. No migration, no new
environment variable, no plugin-api change.

### Changed — conductor no longer reads `is_dry_run` (#2640) (2026-12-08)

`conductor_runs.is_dry_run` was never set: no path creates a dry run, and a workflow preview
(`previewRun`) stores no run at all and runs agent steps as tool-less turns (ADR 0043). The
kernel's TypeScript drops the field (`ConductorRun.isDryRun`, `startRun`/`runStore.create`
input, the `notifyRunEnded`, incident and `say`-authority branches that tested it). The column
and its partial indexes stay; the SQL predicates `is_dry_run = false` stay so the planner keeps
using those indexes. **Note for the next conductor migration:** drop the column and rebuild the
indexes `0004_conductor_run_claim`, `0007_webhooks` and `0014_webhook_cancelled_event` without
the predicate, then remove the predicates in `runStore.ts` and `webhookSubscriptionStore.ts`.
No migration, no new environment variable, no plugin-api change.

### Fixed

- plugin memory files keep the turn's discretion labels (#2655)

---

## [0.298.1] - 2026-12-08

### Fixed — conductor human steps enforce `responseSchema` (#2639) (2026-12-08)

A human step accepted `human.responseSchema`, but nothing checked a response against it.
`resolveAwait` now validates every response (JSON Schema 2020-12, `checkHumanResponse` in
`@idaria/conductor-core`) after the holder check and before it is recorded. A response that
does not match is refused with `AwaitResponseInvalidError`: nothing is stored, the await stays
open, the run does not move. The operator route `POST /awaits/:awaitId/respond` answers
`422 conductor.response_invalid` with `problems` (JSON pointer and rule, never the submitted
values); the card resolver (`conductorAwaitResolver@1`, which sends `{ approved }`) passes the
error on, so a step whose schema asks for more than `approved` can only be answered through
the route. Publish validation refuses a schema that does not compile
(`human_response_schema_invalid`); one that reaches a run anyway refuses every response.
No migration, no new environment variable, no plugin-api change.

### Fixed

- conductor human steps enforce their responseSchema (#2659)

---

## [0.298.0] - 2026-12-08

### Admin UI: access scope bindings on the plugin page, "Gruppe" for role principals

The admin UI pin moves to idaria-admin `4ac678cf` (idaria-admin#79, #82). The plugin page gets an Access section (ADR 0424): every access scope the plugin declares, with its label and reason, the people and groups bound to it, adding a person (directory search, an e-mail address or a `user:` reference) or a group, and saving the complete set against the consent revision. A scope without bindings reads "admins only"; orphaned bindings are shown and dropped by the next save; unreadable bindings, or an instance that cannot hold them, lock the section with a notice. The grants pane and the access section keep each other's revision current, keep local edits only when their own half did not change, and drop reads that answer after a newer state. The `role:` principals of availability, workflow human steps, approvals and access scopes read "Gruppe" / "group" and their members "Mitglieder" / "members"; approvals name who is responsible. The workflows screen opens the groups tab from `?tab=roles`.

### Added

- admin UI binds access scopes on the plugin page (ADR 0424) (#2651)

---

## [0.297.0] - 2026-12-08

### Added — workflow steps no agent can run: `conductor_only` (ADR 0423) (2026-12-08)

A manifest capability may declare `conductor_only: true` next to `deterministic_action: true`. The
kernel then runs its tool only as the action of a Conductor step of the declaring plugin. The
registry hides such a tool from every ordinary lookup (agents, helpers, the model's tool loop,
trigger data actions, tool servers, setup option resolvers, the canvas action path); only the run
executor finds it (`getAction`), and the stored handler runs the plugin's code only inside that
step's action scope, which now carries the action id and the declaring plugin, ends when the step
settles and is cleared at every turn entry. `ctx.tools.invoke` refuses it with
`ToolInvokePermissionError` code `conductor_only`, ahead of every grant; the Builder preview offers
it to no model. An invalid declaration (not a boolean, without `deterministic_action`, with
`canvas_output`) fails the activation. Refusals are logged as `[security-audit] conductor-only`,
folded per tool, route and caller for an hour; a refusal at the handler gate is an error each
time. The admin API reports `conductor_only_tools`; a package upload that drops the flag needs
the update confirmation `removes_conductor_only` (with `conductor_only_removed` and
`agents_gaining_tools`). `@idaria/plugin-api` 1.131.0 adds `readConductorOnlyDeclarations` and
`CONDUCTOR_ONLY_REFUSAL_CODE`. No migration, no new ENV variable.

Also: the Conductor action scope is now a module-private store (no global key a plugin could
enter), every turn entry including `Orchestrator.runTurn` (verifier, routines) clears it, the
`deterministicActionRegistry` service is a read-only view for plugins, and the Builder's name
collision check sees `conductor_only` tools. Behaviour change for all actions: when two plugins
declare the same action id, the step runs nothing.

### Docs — ADR 0437 records landing without the merge queue; three docs corrections (2026-12-08)

ADR-0437 records the owner decision of 2026-12-08 and supersedes ADR-0381: the merge queue is
off, the required checks on `main` are not strict, and one coordinating session lands pull
requests serially with a REST squash merge (head-SHA guard, green required checks on the
current head, never on `dirty` or `blocked`, no `update-branch`, about 30 seconds between
merges). The accepted risk, two individually green pull requests breaking `main` together, is
met by watching `main` after each batch and stopping on red. AGENTS.md ("Landen", the REST
bullet) and CONTRIBUTING.md ("Merge") name the rule. Also corrected: `docs/getting-started.md`
names `node scripts/admin-ui-checkout.mjs` before the build-from-source line, which failed on a
fresh clone without `./web-ui` (#2644); `docs/security-architecture.md` points to the
memory purge where it is today, `/system/storage#memory-purge`, instead of
`/admin/danger-zone` (#2645; ADR-0120 keeps the path of its time); `docs/local-dev.md` says
that `idaria-dev seed` always needs an LLM key and that `--skip-routine` only leaves out the
routine's LLM turn, and the seed's error message names System → LLM access (#2646).

### Added

- conductor_only capabilities run only as workflow steps (#2658)

---

## [0.296.0] - 2026-12-08

### Changed — a team member that can write starts with this conversation's labels (#2607, ADR-0431) (2026-12-08)

A lead that consults a member of its team handed the member every label its own turn held,
including the context labels of other conversations it had recalled. When the member then
wrote through an integration (the CRM agent of `idaria-integration-odoo`, ADR-0421), the
integration egress checked those conversations against the CRM's readership and refused the
write, so "the person asks the lead, the member writes after the person confirmed" never
worked. Now a team member that holds a plugin whose manifest declares a tool with
`side_effects: write` (base modules and switched-off grants do not count) starts without the
context labels of other conversations. Source and classification labels stay, the inbound check
still reads the lead's full label set against the room, whatever the member's run stores keeps
the dropped labels (`keptLabels`, `labelsToKeep`), and what was dropped is audited with label
ids only (`write_member_current_conversation`). Ordinary consultations under a grant and
members that only read are unchanged. `ConsultationBrokerDeps.pluginMayWrite`,
`DiscretionStore.pluginMayWrite`. No migration, no new environment variable.

### Documented — A CRM write names a person or a neutral phrase; note texts reach the model on an operator entry (ADR-0429) (2026-12-08)

The end-to-end test of the sales team left two decisions open. ADR-0429 supersedes
ADR-0421 in one point: the "recorded for" line of a CRM write (preview, log note, last line of a
note, answer) names the display name the channel stated (`callerUserRef.displayName`, today
Teams) and otherwise a fixed phrase that names the channel ("eine Person im Web-Chat von
idaria"), never a principal or another raw id. The principal stays in the draft key and the
plugin's log; the kernel follow-up is a display name for web-chat turns. Second, an owner
decision of 2026-12-08: the text of internal log notes on leads and opportunities (`mail.message.body`,
read pinned to `crm.lead`, subtype `mail.mt_note`, through the CRM toolkit) may reach the model
so that the CRM agent can summarise notes. Messages to followers and filed e-mail are not
readable. The plugin does not declare `body` in `piiFields`, and one scoped entry stands in
the privacy guard's `non_personal_fields` on the operator's decision (working form
`odoo_crm_execute:mail.message/body`); `author_id` stays masked, the identity detector still
masks the column on a hit, and removing the entry masks the text again from the next turn; what
earlier turns read stays in history, answers and memory. On a kernel with ADR-0430 (v0.289.0 and
later) the operator releases the field on Privacy → Fields with "release anyway", which writes
the entry and the audit row `privacy.field_override`; the field is listed there after a read of
a note while `body` was still masked, and an entry typed before that keeps it off the page. Only
on an older kernel the operator writes the entry into the setting and then confirms the field on
the page. The record states that this deviates from the purpose of
`non_personal_fields` (ADR-0091, ADR-0094) for this one field, names the accepted residual risks
(names and what people wrote about people reach every model of the turn, also the display name in
the last line of a note the agent wrote; a note can carry text meant as an instruction to the
agent, bounded by the preview and confirmation of every write) and why the clearing is the
operator's: a plugin's declaration of a column as not personal is a proposal the operator takes
over (byte5ai/idaria#2588, decided as ADR-0430), and for free text a plugin should not declare
one. The Odoo rights of the technical user bound the read; the asking person
needs none of their own. Follow-ups: byte5ai/idaria#2593 (display name for web-chat turns),
ADR-0428 (proposed, automatic remembering per agent), and the help text of
`non_personal_fields`. ADR-0421 gets a note on its status line only. No code change in this
repository, no migration.

### Added

- a writing team member starts with this conversation's labels (#2635)

---

## [0.295.0] - 2026-12-08

### Added — a Conductor human step notifies its holders when it opens (#2569, ADR 0422) (2026-12-08)

When a run reaches a human step, its holders now get the step's message on its channel
right away (within one await-worker tick), with the same approval card as a reminder and
without the `Reminder:` prefix. Before, the first message was the first reminder, one
`reminderInterval` later, and a step without a reminder interval reached nobody outside the
operator inbox (Spec 005 US5; drift found in #2563). The worker claims each notice once
(`notified_at`, claim-then-send, replica-safe) and delivers it through the reminder path.
The first reminder is due one interval after the notice, never in the same tick; the notice is at most once and stays owed for up to 15 minutes while the channel's sender is not registered yet (boot). A step can opt out with `human.notifyOnOpen: false`; timer
awaits are never notified. Migration `0019_await_open_notice` (Conductor series) adds
`conductor_awaits.notified_at` and marks every await that already exists as notified, so an
update sends no wave of messages for steps that were already waiting. Visible change:
existing workflows now message their holders whenever a human step opens. No new
environment variable.

### Added

- conductor notifies the holders when a human step opens (#2580)

---

## [0.294.0] - 2026-12-08

### Added — an operator deletes what an uninstalled plugin left; uninstall keeps it (#2574, ADR 0425) (2026-12-08)

An uninstall keeps a plugin's data, as it always did; deleting it is now a separate, previewed
and audited operator action. Three routes on `/api/v1/admin/runtime` (session required):
`GET /plugin-data` lists uninstalled plugin ids with leftover data (estimated counts only) and
`plg_` names no known id accounts for; `GET /plugin-data/:id[?include=a,b]` returns the
inventory of any id and, for a plugin that is not installed, a `previewToken` (HMAC with a
sub-key of the session signing key, 10 minutes, bound to the inventory and the selection);
`DELETE /plugin-data/:id` with `{ confirm: "<id>", previewToken, include? }` deletes. The stable
error codes are listed in ADR 0425 D2.

What belongs to a plugin is decided by evidence (`platform/pluginDataInventory.ts`): the ledger
its manifest names, the relations created by the migration files its own ledger records as
applied (`pluginDataMigrationScan.ts`, which masks comments, literals and `$$` bodies and treats
anything it cannot read with confidence as no evidence), its archetype schema and roles, and the
rows of its kernel tables (`PLUGIN_OWNED_KERNEL_RELATIONS`, emptied with one `TRUNCATE`, the
tables stay). Names outside the plugin's `plg_` prefix and `plg_` relations without evidence are
kept unless the operator includes them by name; names another plugin may own are `contested`
and never deleted. Kernel relations are never dropped. The SQL part runs in one transaction
under the plugin's namespace lock (`PLUGIN_NAMESPACE_LOCK_NS` 4421, keyed on the archetype schema
name, which `runPluginMigrations` now takes before its unchanged ledger lock), refuses when an
object outside the archetype schema depends on it, and writes the new audit action
`plugin.data_purge` inside the transaction. Memory trees and Teams attachment files (only under
`TEAMS_ATTACHMENT_KEY_PREFIX`, none a kernel row still references) go after the commit, best
effort, with a second audit row naming every key left in place.

A SQL grant with no grant on record (`PUT /installed/:id/grants` with `sql: true`) over leftover
SQL data answers 409 `runtime.sql_existing_data` with names and counts unless the body sets
`adopt_existing_data: true`; the adoption is recorded in `plugin.grants_change`
(`after.sql.adopted_existing_data`). The install job's `activation_state.missing` marks such a
grant with `existing_data: true`. `lifecycle.uninstall_policy` is deprecated: still accepted,
never evaluated, one notice per plugin; it is removed from the boilerplate and the two reference
plugins. No migration, no new environment variable, no plugin-api change.

### Admin UI: plugin data an uninstall left behind, adopt existing data on a SQL grant

The admin UI pin moves to idaria-admin `834dff63` (idaria-admin#80, also carrying #76/#78). Under Capabilities → Plugin data an operator sees what uninstalled plugins left (tables, archetype schema, kernel rows, memory trees, files) and deletes it in a previewed, audited step (ADR 0425). A SQL grant over existing data asks before the plugin adopts it.

### Added

- delete an uninstalled plugin's data on purpose (ADR 0425) (#2648)

---

## [0.293.0] - 2026-12-08

### Added — `turnContext@1` is a contract: turn id, unattended mark and tool call from the kernel's record (ADR 0427, #2578)

A plugin that decides by the turn it runs in (first reader: the CRM write confirmation of
ADR 0421) had only the kernel's turn scope accessor to ask, handed out without a contract and
with `run`, so the values it read could be stated by plugin code. `@idaria/plugin-api` 1.128.0
adds `TurnContextService` with three read-only members: `turnId()`, `isUnattended()` and
`toolCall()` (agent slug, channel type, conversation id, caller principal). The kernel answers
them from its own record of the agent turn: `openAgentTurn` now takes the turn's id and tool
call context (`AgentTurnRecord`), stated by the in-process and the subscription-CLI turn at
their start and read by `kernelTurnRecord()`. A turn scope a plugin opens changes none of the
answers; it can only add the unattended mark. Outside an agent turn, after it ended, where
the kernel acts for another agent and in every handler a plugin starts through
`ctx.tools.invoke` there is no turn id, and a placeholder id of an entry point
(`http-chat-<scope>`) is never reported.

The service name is now decorated: no plugin provides or replaces `turnContext`. The object a
plugin resolves still carries the members of the turn scope accessor beside the three contract
members (`current`, `currentTurnId`, `run`), because `idaria-integration-odoo` 0.9.0 and the
bundled readers (knowledge graph, diagrams, orchestrator-extras, transcription adapter) use
them; they go in a follow-up once those readers ask the facade. Kernel reads are unchanged.

### Terminology: "Gruppe" for `role:` principals

`docs/terminology.md` gets the term **Group** ("Gruppe"): the named set of people the operator keeps, named as `role:<key>` in agent availability, workflow human steps and approvals, and plugin access scopes (ADR 0424, owner decision). Its people are its members ("Mitglieder"); the code name stays `role`. An agent's role or job profile, account roles and technical roles keep their word. The admin UI follows in idaria-admin#82.

### Fixed — quickstart names the real admin pages (#2642) (2026-12-08)

README, `docs/getting-started.md` and `docs/deployment.md` pointed operators to "Admin → LLM access", `/admin/users` and `/admin/audit`, none of which exist in the admin UI. They now name **System → LLM access** (`/system/llm`), **Access → Users** (`/access/users`) and **Access → Audit log** (`/access/audit`). ADR 0423 and 0433 are marked Accepted in the index and their Status lines, since they merged in #2625.

### Changed — the help of `non_personal_fields` names the ADR-0429 exception (#2597) (2026-12-08)

The help text of the privacy-guard setting `non_personal_fields` said "never list a field that
can hold a person" without naming the one exception ADR-0429 decides: the text of internal log
notes on CRM leads and opportunities (`odoo_crm_execute:mail.message/body`). It now names that
one exception, says that listing it is the instance's own decision that sends names and note
content to the model (risks in ADR-0429), and tells the operator to release the field on
Admin › Field classification ("Release anyway") after a turn has read a note while it was still
masked, instead of typing the entry (a typed entry keeps the field off that page), so the audit
log names the field and the rating the release overrode. Help text only, in English and German;
`@idaria/plugin-privacy-guard` 0.16.6. No behaviour change, no migration.

### Added

- turnContext@1 facade over the kernel's turn record (#2600)

---

## [0.292.1] - 2026-12-08

### Changed — `main` lands without "up to date" and without the merge queue (2026-12-08)

Owner decision 2026-12-08. The merge queue of ADR-0381 was switched on in the morning and off
again in the afternoon: enqueuing works only through GraphQL, and with many parallel sessions
every enqueue failed on GitHub's secondary GraphQL limit (no pull request entered the queue in
two hours, while 21 finished pull requests waited, 13 of them behind `main`). The ruleset
"Protect Main" now requires the five checks (`middleware`, `schema`, `desktop`, both `audit`
legs) without `strict`, and `strict` is off in the classic branch protection as well;
`enforce_admins` and the pull request requirement stay. A green, reviewed pull request is
squash-merged over REST (`PUT …/pulls/<n>/merge` with `sha`) without updating it onto `main`.
Accepted risk: two individually green pull requests can break `main` together (ADR-0381,
option B); a red `push` run on `main` is fixed first. ADR-0381 stays `Proposed`; a record for
this decision follows. AGENTS.md "Landen" follows.

### Admin UI: workflow result labels in the reader's language, proxy relay errors

The admin UI pin moves to idaria-admin `ac8a25c8` (idaria-admin#76, #78). Workflow run views resolve the labels of typed action results (summary figures, fields, links) in the reader's language and fall back to English, so a plugin that sends `{ en, de }` labels (ADR 0434) no longer drops the figure or shows a German label in an English UI. The admin proxy drops the `Expect` header and answers a failed relay with a 502 error envelope instead of hanging (idaria-admin#76).

### Fixed

- admin UI result labels in the reader's language (#2636)

---

## [0.292.0] - 2026-12-08

### Added — automatic memory is a per-agent switch (#2582, ADR-0428) (2026-12-08)

Fact extraction, auto-promotion and the MCP knowledge-graph ingestion wrote what a turn said —
including tool results — into an agent's long-term memory, and prompt rules did not stop them.
An operator now switches automatic memory off per agent: `agents.auto_memory` (migration 0145,
default `true`, so every agent keeps today's behaviour), `GET`/`PUT
/api/v1/operator/agents/:slug/auto-memory` (`{ enabled }`, `expected_revision`, audited as
`agent.auto_memory_change`). The kernel reads the column live right before each write
(`autoMemoryGate.ts`): with the switch off there is no fact extraction, no auto-promotion and
no MCP ingestion, and the turn is written tail-only (kept for the conversation, no
cross-session recall, never promoted later) — fast-lane answers, recording transcripts and
the briefing's session summary included. Anything but an explicit `true` — no agent row, a
failing read, no database — counts as off (fail closed). Session transcripts under
`/memories/sessions`, manual saves and the agent's `memory` tool are not affected. No new environment variable. The operator UI shows the switch in the agent's memory tab (idaria-admin#69, already in the admin UI pin).

### Added

- per-agent automatic memory switch (ADR 0428) (#2609)

---

## [0.291.9] - 2026-12-08

### Fixed — a failed sign-in with a non-ASCII address is audited under its own account (#2622)

The failed-sign-in audit (`auth.login_failed`, #1315) looked up the account with the limiter's folded key, which strips diacritics (`x-ö@example.com` → `x-o@example.com`). The row and the log line then named no account, or another person's account whose address folds the same way. The audit now looks the account up the way the sign-in does: the trimmed address as sent, and only a row in the same limiter bucket. The one-row-per-minute window is keyed by that same address (trimmed, ASCII lower-cased), so two accounts whose addresses fold together each get their own row. No migration.

### Fixed

- failed sign-in audit names the account the sign-in would (#2626)

---

## [0.291.8] - 2026-12-08

### Conductor agent steps call MCP tools unattended (#2564)

An agent step of a Conductor run now runs its turn with `mcpUnattended` (ADR-0206), as action steps (`mcpActionInvoker`), routines and trigger firings already did. A run has nobody to answer an MCP sign-in or input request. An `auth_required` or `input_required` outcome therefore ends as a typed refusal instead of starting an OAuth flow or parking a question nobody sees. The open turn scope, including its MCP identity, is kept and only gains the flag. ADR-0242 named the Conductor agent step as the next unattended caller.

### Fixed

- conductor agent steps call MCP tools unattended (#2596)

---

## [0.291.7] - 2026-12-08

### Conductor publish refuses an invalid cron trigger (#2566)

Publishing a workflow, or instantiating a template, now runs every cron trigger through `checkCronSchedule` (ADR 0240) in `publishValidation.ts` and refuses a pattern it rejects with `400 conductor.invalid_graph` and the new validation code `invalid_cron`. The message names the trigger and the refusal reason (`unsupported_syntax`, `question_mark`, `fires_at_most_once`, …). The minimum gap is one minute, the Conductor's poll interval, which a 5-field pattern always meets. The builder's prompt now spells out the accepted syntax. Before, `scheduleStore.reconcileOnClient` dropped a pattern `isValidCron` rejected without a word, so the workflow published and never ran, and it stored patterns the check refuses. Stored schedules are not touched, but a workflow whose stored pattern fails the check (or a cron trigger without a pattern) can only be republished once its cron is fixed.

### Fixed

- conductor publish refuses a cron the schedule check rejects (#2581)

---

## [0.291.6] - 2026-12-08

### `query_graph` in the kernel answers like integration-odoo 0.9.0 and declares its PII (#2579)

The kernel copy of the sub-agent tool `query_graph` (`@idaria/verifier`, `createGraphLookupTool`) now returns the shape of `idaria-integration-odoo` 0.9.0. Records of `res.partner` and `hr.employee` are listed under `people`, every other model under `entities`. A node's synced fields are columns of the row, not a nested `extras` object. The tool declares `piiFields` per column (`GRAPH_LOOKUP_PII_FIELDS`: a person's name, e-mail, phone and VAT id, and a department's `managerName`). Privacy Shield v4 applies a declaration only to the columns of the one record array, so these columns stay masked even where an operator entry would clear them. The declaration does not touch journal, account or department names; the classifier and operator entries decide those as before. The CRM scope gets no graph lookup (ADR 0421 §6). A test covers the declared columns at the shield boundary.

### Fixed

- kernel query_graph answers like integration-odoo 0.9.0 (#2584)

---

## [0.291.5] - 2026-12-08

### Fixed — the kernel boots with a sign-in method when the stored active subset names none that is allowed (#2619) (2026-12-08)

`platform_settings.auth.active_providers` is filtered at boot against the methods `AUTH_PROVIDERS`
allows and that are fully configured. A stored subset that lost every entry to that filter (for
example `["entra"]` after the `MICROSOFT_APP_*` secrets were removed) activated no method at all,
and nobody could sign in. `resolveActiveProviderIds` now treats such a subset like an empty one, as
ADR-0113 describes: all allowed methods become active, and the boot log says so. Accounts that only
sign in through the missing method still cannot sign in; an existing local account can, and fix the
configuration. This is deliberately fail-open: an admin's choice to turn password sign-in off is set
aside until one of the stored methods is configured again, then the stored subset applies again. A
deployment that must never offer password sign-in limits `AUTH_PROVIDERS` instead. No migration, no new environment variable.

### Fixed

- boot keeps a sign-in method when the stored subset is void (#2629)

---

## [0.291.4] - 2026-12-08

### Fixed — sign-out names an IdP sign-out URL only for that IdP's session (#2621) (2026-12-08)

`POST /api/v1/auth/logout` without a session cookie, or with one that does not verify (garbage,
expired), answered with the sign-out URL of every active OIDC sign-in method. The web UI sends the
browser to the first one, so a password user whose session had expired landed on the Microsoft
sign-out page. The route now names an IdP sign-out URL only for a session minted by that provider;
otherwise `logout_urls` is empty and the UI lands on idaria's sign-in page, as the API type in
idaria-admin already describes. An IdP session whose idaria cookie already expired therefore gets
no IdP sign-out URL either; the route cannot tell which method an unverifiable cookie came from. No migration, no new environment variable.

### Fixed

- logout names an IdP sign-out URL only for its own session (#2628)

---

## [0.291.3] - 2026-12-08

### Fixed — accounts with a dotless or non-ASCII email get a graph identity (#2618)

The knowledge graph checked a `ChannelIdentity` email with zod's `.email()`, which needs a dot in the domain and ASCII only. The account rule (`isValidLoginEmail`, #1321) keeps dotless intranet domains such as `admin@localhost` and non-ASCII addresses on purpose. Such an account signed in, but the identity write failed, the session carried no `idaria_user_id`, and memory, usage and the other identity-bound routes answered 401, so the admin UI looped back to `/login`. The rule now lives once in `@idaria/knowledge-graph-neon` (`accountEmail.ts`); the graph schema and `src/auth/loginEmail.ts` use the same function. Accounts that hit this get their identity on the next sign-in. No migration, no new environment variable.

### Fixed

- graph identity accepts every address an account signs in with (#2620)

---

## [0.291.2] - 2026-12-08

### The Conductor builder scores its draft with the publish checks (#2586)

The builder agent used to score each draft with the core `validate()`. Errors that only the publish route checks never reached its self-correction attempt: an invalid webhook URL (`invalid_action_input`), an operator account UUID used as a human principal (`invalid_user_ref`), and, once #2581 lands (#2566), an unsupported cron (`invalid_cron`). The builder called such a draft valid, and the publish then refused it. It now scores with `validatePublishGraph`, with the event ids as before plus the required inputs of known actions. Known action and agent ids stay out on purpose, so a placeholder step for a missing connector survives. The builder also gets `isOperatorAccountId`; a failing lookup is logged and does not fail the turn. For `invalid_action_input` the correction tells the model not to invent a URL or another value and to keep a run-token placeholder instead.

### Fixed

- conductor builder scores drafts with the publish checks (#2589)

---

## [0.291.1] - 2026-12-08

### Fixed — a failed Teams install no longer leaves a bot Teams never lists (#2599) (2026-12-08)

Seen on idaria-dev: the first `POST /teams/{id}/installedApps` of a new agent answered 400
("Failed to execute Skype backend S2S request BulkMembershipS2SRequest"). Graph had created the
app installation, but the bot never joined the team. The replication wait retried, Graph answered
409, the connector reported `already-existed`, and the identity became `installed`: Teams never
listed the bot until an operator removed the app from the team and installed it again. The
provisioning runner now distrusts `already-existed` in a team or chat where an install of its own
failed, in the same run or an earlier one of the same process: it removes the app from that target
once (`uninstallFromTeam` / `uninstallFromChat`) and installs it again, and retries with backoff
while Graph still reports the removed app. A clean `already-existed` stays idempotent, and a failed
install elsewhere does not make a target suspect. A connector without the uninstall method keeps
the old outcome and logs that the install may be incomplete. A restart forgets the mark. No
migration, no new environment variable.

### Fixed

- complete a half Teams install instead of reporting it installed (#2615)

---

## [0.291.0] - 2026-12-08

### Local test and build runs are limited to two at a time

Parallel agent sessions each started a full suite and drove a 16-core machine to load 309.
In `middleware/`, `npm test`, `npm run test:pg` and `npm run build` now go through
`scripts/heavy-run.mjs`: two slots shared by all worktrees of a machine, no lock with `CI=true`
and none in the image build (the Dockerfile runs `build:unlocked`).
Locally a run tests 2 files in parallel instead of 4 (`IDARIA_TEST_CONCURRENCY`, at most 4), and
the new `npm run test:file -- <files>` runs single test files without a slot.

### Added — the kernel checks access scopes at plugin routes (ADR 0424, part 1) (2026-12-08)

A plugin's declared access scopes now take effect at its routes. Tool scopes and
`ctx.accessScopes` follow in a second kernel change; until then the kernel still refuses a tool
registration that names a scope.

- **Declaration and consent:** the catalogue reads `permissions.access_scopes`
  (`permissions_summary.access_scopes`). The operator binds each scope to people (`user:<e-mail>`,
  `user:<kind>:<id>`) and groups (`role:<key>`, Conductor roles) on the plugin's consent surface
  (`PUT …/runtime/installed/:id/grants` with `access_scopes`, the complete set, revision-checked,
  `granted_by` from the session). The view shows `declared.access_scopes`,
  `granted.access_scopes`, `orphaned_access_scopes` and `access_scopes_unreadable`. Every binding
  change writes `access_scope.grant` or `access_scope.revoke` (one row with `before: "unknown"`
  when the prior state could not be read); a change of bindings alone does not re-activate the
  plugin. Uninstall and a fresh install drop the bindings; an update keeps them only for scopes
  both versions declare, after a successful `onMigrate`. Each such clean-up is one
  `access_scope.revoke` row with the kernel as actor (`system:access-scope`).
- **The caller on the request:** every plugin route first clears `req.idariaCaller`; `session`
  and `teams-sso` routes then state it (principal, administrator, the plugin's held scopes), in
  a property that is neither writable nor configurable. A Teams caller is named through the
  directory person behind the token's `oid`, never through the token's sign-in name, and is an
  administrator only by the Entra object id of an active, allow-listed account in the
  instance's sign-in tenant.
- **The check:** a route registered with a declared `scope` refuses a caller without it with
  `403 access.scope_required` after authentication, before the route's own body parser and its
  handler see the request (the kernel's global JSON parser has already read a JSON body by then;
  the handler does not get it); the response names no scope. A scoped prefix beneath a broader
  prefix mounted earlier without that scope fails the registration.
  `scope` with `public`, `custom` or `body: 'raw'`, and an undeclared scope, fail the
  registration. An `AccessScopeRequiredError` a handler lets escape gets the same answer.
  Administrators hold every scope; their use without a binding is recorded once per account,
  scope and day (`access_scope.admin_use`).
- **One group membership source:** the Conductor's role snapshot answers availability, scope
  group bindings and, newly, the audience floor's roles (its role source was wired empty, so
  rows in `audience_role_grants` and `audience_role_denials` reached nobody; they now apply).
  Each person present is looked up under their routing principal. An incomplete group confers
  no membership; it closes the floor only when the floor has grants or denials for that group,
  and the floor reads the snapshot only once it has loaded, so one unreadable group or a boot
  does not close every room.
- **UI convenience:** `GET /api/v1/ui/navigation` leaves out entries whose plugin route needs a
  scope the caller lacks; `GET /api/v1/auth/me` lists `access_scopes`.

Migration **0144** (`plugin_access_scope_grants`). No new environment variable, no plugin-api
change.

### Added

- kernel checks plugin access scopes (ADR 0424) (#2608)

---

## [0.290.4] - 2026-12-08

### Fixed — privacy verbs keep declared field classes (2026-12-08)

Datasets the Privacy Shield's verbs derive (`v4_filter`, `v4_sort`, `v4_top_n`, `v4_select`,
`v4_distinct`, `v4_group`, `v4_aggregate`, `v4_join`, `v4_union`) now keep the field classes a
tool declared for its result (`piiFields`, spec 2042 §5.10), also under a name `v4_union` gives a
column. Built-in privacy guard 0.16.6. No migration, no new environment variable.

### Fixed

- privacy verbs keep declared field classes (#2616)

---

## [0.290.3] - 2026-12-08

### Fixed — sign-out acts only on requests from idaria's own site (#2623) (2026-12-08)

`POST /api/v1/auth/logout` now answers 403 `auth.cross_site_refused` to a request the browser
marks `Sec-Fetch-Site: cross-site`, and changes nothing for it: no server-side sign-out and no
cookie cleared. For every other request the route clears only the cookies the request carried
(`idaria_session`, `idaria-ui-prefs`); a valid session still ends every session of the user as
before (ADR-0106). The web UI calls the route from its own origin and is unaffected. No
migration, no new environment variable.

### Fixed

- logout acts only on requests from idaria's own site (#2627)

---

## [0.290.2] - 2026-12-08

### Added — ADRs 0423 and 0433: conductor-only capabilities, uploads kept from an agent's model (2026-12-08)

Two decisions for stage 2 of the receipts follow-up, where the agent that talks to people is
assigned the plugin whose workflow actions no agent may run. Both are text only (status
`Proposed`); nothing runs differently in the kernel yet, the implementations follow in their
own pull requests with a security review.

- **ADR 0423:** a capability in `manifest.yaml` may declare `conductor_only: true` (requires
  `deterministic_action: true`, excludes `canvas_output: true`). The kernel then runs the tool
  as the action of a workflow step and through nothing else: it is never in an agent's or a
  helper's tool list, `ctx.tools.invoke` refuses it with the code `conductor_only` ahead of the
  grant check, the canvas action path and the tool servers answer as for an unknown tool, and
  the Builder preview, the fast lane and trigger data actions refuse it as well. The
  caller is established from the kernel's own action scope, never from anything a plugin sets,
  and the registry does not hand the plugin's handler out: one kernel function calls it (the
  place ADR 0424 uses), so a route a dispatcher forgot is refused. An action step runs only the
  tool of the plugin that declared the action. Amends rule 1 of ADR 0393.
  Default is `false`; published plugins are unchanged. Inventory: only `integration-pleo`
  (six actions) will declare it; the canvas actions of `x-studio` stay as they are.
- **ADR 0433:** an agent gets the setting `upload_ingest` (`on` by default, today's behaviour).
  With `off`, no model of the agent's turns receives an upload: no image block, no extracted
  text, no `read_attachment` or `transcribe_recording`, no file name, storage key or signed URL.
  The `[attachments-info]` block is removed where the message enters the turn, so it is neither
  stored nor replayed. The message carries a placeholder (`[file received: #n, media type, size]`), the binding of
  the upload stays, and a plugin tool still reads the file through `turnUploads@1` (ADR 0415).
  A plugin may require the setting (`requires_upload_ingest_off`). Closes the open point of
  ADR 0415.

No code, no migration, no new environment variable.

### Admin UI: run steps as a vertical list, safer catalog grant order

The admin UI pin moves to idaria-admin `83db1052` (idaria-admin#74, #77). The workflow run view shows its steps as a vertical list: one row per phase with status, start time and duration, the step's figures one per line with findings first and in colour, zero values folded away, and a header naming the mode, the messages and the most important finding; no horizontal scrolling. The MCP catalog wizard grants the plugin its tool list before reserving the server, never reserves a server without an installed plugin, asks for an explicit confirmation naming the write tools when a server recommended for a plugin stays open, and shows "locked" only when the server really is reserved (ADR 0418).

### Fixed

- admin UI run trace list and catalog grant order (#2630)

---

## [0.290.1] - 2026-12-08

### Fixed — the memory purge reports the direct-send log (ADR-0420) (2026-12-08)

The user purge already counted and deleted the person's rows of the operator direct-send log
(`operator_direct_sends`), but `POST /api/v1/admin/memory/purge/preview` and
`DELETE /api/v1/admin/memory/purge` did not return the numbers. The preview now carries
`directSendCount` and the report `directSendsDeleted`, both only when the log was counted (user
axis, a log the backend can reach); absent means "not counted", not zero, and a log the backend
cannot reach stays named in the `user_layers_unsupported` warning. The admin UI shows both
(idaria-admin#70). No migration, no new environment variable.

### Fixed

- memory purge returns the direct-send log counts (ADR-0420) (#2614)

---

## [0.290.0] - 2026-12-08

### Admin UI: connect a service from the MCP catalog, direct-message grants, people in the builder, purge layers

The admin UI pin moves to idaria-admin `58c90290` (idaria-admin#65, #69, #70, #71, #72). A service named in the workflow builder (for example Pleo) is recognised from the curated MCP catalog (ADR 0418) and connected through a five-step wizard: verified metadata, shared sign-in with confirmation, a read-only test, a tool-list grant to the plugin only, then on to the workflow; an incident with an expired sign-in links straight to the sign-in step. Plugin grants gain the direct-message policy editor with a confirmation for the whole directory and a send list without message texts (ADR 0420), the directory permission (ADR 0416) and the upload hint (ADR 0415). The builder asks "did you mean …?" for people it cannot find exactly and fills template person slots only when the operator picks someone (ADR 0252). The purge preview and report show workflow positions and messages and the direct-send log. Workflows created from a template open arranged by phase. Also included: the automatic memory switch in the agent memory tab (idaria-admin#69).

### Added

- admin UI connects MCP catalog services and edits grants (#2624)

---

## [0.289.0] - 2026-12-08

### Added — plugins propose non-personal result columns; operators take them over or override a personal rating (#2588, ADR 0430) (2026-12-08)

A plugin tool can now declare result columns it vouches for as structural, not personal
(`ToolRegistrationOptions.nonPersonalFields`, plugin-api 1.127.0) — status and refusal codes,
operation names, technical host names. The declaration is a proposal: the Privacy Shield never
reads it, so a declared column stays masked until an admin acts. The field-classification page
marks declared fields and lists each declaring plugin (`GET /admin/privacy/field-classification/declared`);
`POST …/declared/:pluginId/accept` takes a plugin's declaration over as one undoable bulk batch
(only fields the classifier rates `suggested` or `needs_clarification`). A field rated `personal`
is released only one by one with an explicit override (`POST …/:id/decision` with
`override: true`), audited as `privacy.field_override`. When a later plugin version stops
declaring a column that was taken over, the entry stays and the field is flagged
`declaration_withdrawn` for the admin to acknowledge or revert. Migration
`0146_privacy_field_decision_basis` adds `privacy_field_candidates.decision_basis`
(`plugin_declared` / `operator_override`, NULL otherwise). No new environment variable.
The operator UI (byte5ai/idaria-admin#68) is pinned in `admin-ui.json` at `e28c9378`.

### Added

- plugins propose non-personal columns, operators decide (ADR 0430) (#2604)

---

## [0.288.0] - 2026-12-08

### Added — ADR 0424 and its contract: a plugin declares access scopes, the operator binds them to people and groups (2026-12-08)

A plugin route knew two kinds of caller, a signed-in account and a member of the bot's tenant,
and a tool knew only its agent's grant. Neither could be limited to a part of the organisation.
ADR 0424 records the model and this change lands its types; the kernel's checks follow in their
own pull request.

- **The model:** a plugin declares scopes in `permissions.access_scopes` (`id`, `label`,
  `reason`). The operator binds a scope to people and groups on the plugin's consent surface; a
  group is a Conductor role (product term "group", code name `role`). The kernel checks a scope
  at a route registered with `{ scope }` (`session` and `teams-sso`) and at a tool registered
  with `{ accessScope }`, there for everyone the turn's answer reaches.
- **Administrators hold every scope** (owner decision). Outside a browser session a caller is
  an administrator only by the Entra object id of an active administrator account; an address
  or a linked channel account never makes one. Use that rests on administrator status alone is
  recorded once per account, scope and day (`access_scope.admin_use`).
- **What it narrows today:** Teams tab routes, tool calls in channel conversations, and runs
  started by people who are not administrators. A
  `session` route stays open to every account, because every account is an administrator
  (ADR 0113), until accounts without administrator rights exist.
- **An unattended run needs an originator who holds the scope** (owner decision). Work no
  person's message started (a routine, a trigger firing by time, a workflow run, an API key
  call) runs a scoped tool only when the creator of the routine or trigger, the account that
  saved the workflow or the owner of the key holds the scope; without an originator on record
  it does not run. Each such run is recorded first (`access_scope.unattended_use`), and the
  call is refused when the row cannot be written. The originator answers only for the
  destination they fixed when creating it; every other way out of the run is checked.
- **One place for the tool check, and the result keeps its scope** (owner decision). The
  kernel calls the handler of a scoped tool from one function at the registry, so the model's
  tool loop, `ctx.tools.invoke`, the tool servers, workflow steps and helpers are all covered.
  What the tool returned carries the scope as a discretion label (ADR 0019) into every store
  derived from it, and every later egress is checked again: to people, to another agent, and
  every tool call that leaves the kernel in a turn that holds the label. Such a call passes
  only into a tool registered with that same scope or into a system whose declared readership
  holds the scope. Not reached: the channel's own message history, and administrators.
- **Closed until enforced:** this kernel refuses a route or tool registration that names a
  scope (`platform/accessScopeRegistration.ts`) and publishes no `ctx.accessScopes`, so a
  plugin written against the new types is never served unchecked.

`@idaria/plugin-api` goes to 1.126.0 (additive): `accessScopes.ts` (declaration reader,
`RouteCaller`, `requireRouteScope`, `routeScopeGuard`, `AccessScopesAccessor`),
`RouteRegisterOptions.scope`, `ToolRegistrationOptions.accessScope`,
`PluginContext.accessScopes`. No migration, no new environment variable.

### Added

- access scopes contract (ADR 0424) (#2585)

---

## [0.287.0] - 2026-12-08

### Added — curated MCP catalog, plugin grants with a tool list, servers reserved for plugins (ADR-0418) (2026-12-08)

The kernel reads a curated MCP catalog (`/registry/mcp-catalog.json`, `catalog_version: 1`) from
the configured plugin registries; only entries from `registry.idaria.ai` (alias `hub.idaria.ai`)
count as catalog entries. New operator routes under `/api/v1/operator`: `GET /mcp-catalog?q=`
(exact match on id, name or alias; a typed `catalog_unavailable` / `no_catalog_source` answer
lets the UI offer the manual URL), `GET /mcp-catalog/:catalogId/verify` (RFC 9728 + RFC 8414
check: resource, issuer, PKCE S256, client registration), `POST /mcp-servers/from-catalog`
(only after `verified`), `PUT /mcp-servers/:id/plugin-only` (409 `mcp_server_has_other_holders`
naming agents and published workflows with `mcp:<id>:*` steps) and the wizard's read-only test
route `POST /mcp-servers/:id/catalog-test` (only the entry's reading test tools).

A plugin's MCP grant can name tools: `mcp_tools: [{ server_id, tools }]` on
`PUT /api/v1/admin/runtime/installed/:id/grants` (ADR-0407 surface, `missing[]` gains
`kind: 'mcp_tools'`, audit `plugin.grants_change`). Manifests may declare
`mcp_dependencies: [{ catalog_id, tools }]` (needs `permissions.mcp`; read strictly), which
bounds consent and is mandatory on `plugin_only` servers. A `plugin_only` server is closed to
agents, helpers, skills and Conductor `mcp:<id>:*` actions in five places (grant store, agent
hydration, runtime call guard, action catalog, action invoker), also under `service`
delegation. The package ingest drops tools a new version no longer declares. New setup field
type `mcp_server` (optional `catalog_id`), checked on install and on edit. New audit actions
`mcp_server.plugin_only_change` and `mcp_server.catalog_test` (tool name and status, no arguments).
The catalog is fetched through `guardedOutboundFetch` and trusted only at the Hub's canonical base
URL; an empty `mcp_tools` list never removes a server-wide grant (409
`runtime.mcp_grant_server_wide`). `@idaria/plugin-api` 1.125.1 documents the accessor rules
(documentation only).

Core migration **0141** (`0141_mcp_catalog_plugin_tool_grants.sql`): `mcp_servers.catalog_id`,
`mcp_servers.plugin_only` (default false, existing servers stay open), `plugin_mcp_grants.tools`
(NULL = the pre-0141 server-wide grant; CHECK non-empty). No new environment variable. The
catalog document lives in `byte5ai/idaria-hub` (`catalog/mcp-catalog.json`, first entry Pleo).

### Added

- curated MCP catalog and plugin tool grants (ADR 0418) (#2606)

---

## [0.286.0] - 2026-12-08

### Added — `idaria-dev scenario --sales`: sales funnel team for the test instance (2026-12-08)

A second scenario next to "management team": lead "Vertrieb" (no plugins) with member "Chancenbert" (`@idaria/agent-odoo-crm`, Privacy Guard), a team edge per ADR 0384/0387, available to named people only. The CRM connection of `@idaria/integration-odoo` is set only through its `odoo_crm_*` fields from `IDARIA_DEV_ODOO_CRM_*` (shell or `~/.idaria-dev/odoo-crm-test.env`); the main Odoo connection is left alone. A host guard aborts when the CRM host is the main connection's host or is not local, and allows writes for exactly that host; when `@idaria/agent-odoo-crm` or integration-odoo 0.9.0 is missing the script aborts without building anything (`--check` only runs the checks). New variables in `scripts/dev-env/dev.env.example`, section "Sales-Szenario" in `docs/local-dev.md`, tests `odoo-crm-guard.test.mjs` and `scenario-sales.test.mjs` (mock kernel). The script also writes `PUT /operator/agents/vertrieb/consultation/grants/chancenbert` with `{"maxCallsPerTurn": 1}` after clearing old explicit grants (ADR 0421 rule 4); the management scenario is unchanged. Dev scripts only, no kernel change.

### Added

- idaria-dev scenario --sales (Vertrieb + Chancenbert, CRM host guard) (#2570)

---

## [0.285.0] - 2026-12-08

### Added — `operatorDirectSend@1`: an agent writes to directory people on an operator grant (ADR-0420) (2026-12-08)

The kernel now publishes the service the contract of #2567 describes. A plugin that declares
`permissions.direct_messages` (channel types) asks for it; the operator answers on the plugin's
consent surface (`PUT /api/v1/admin/runtime/installed/:id/grants`, key `direct_messages`) with a
policy: which agents write, which people (`list` of directory person ids, or the whole
`directory`), `daily_limit_per_recipient` (default 1, at most 5), `daily_limit_total` (required
for `directory`), `rate_per_minute` (default 30, at most 120) and a delivery window (time zone,
weekdays, hours). The kernel validates the policy on write and on read; a stored policy it
cannot read grants nothing. Every grant change is an admin audit row.

Each `send` is decided by the kernel alone and fails closed: no grant, an agent not named, a
person outside the list (checked before the directory), an agent without its own identity on
the channel, outside the window, over a limit, or a call from inside a model turn. A real send
reserves its log row before the channel is called (`sending`, counted under a transaction-level
advisory lock per plugin). A partial unique index on (plugin, key hash) over the key-holding
rows (`sending`, `delivered`, `outcome_unknown`; never dry runs) makes a second send with the
same `idempotencyKey` impossible: `delivered` + `replayed`, `refused: in_flight`, or
`unreachable: outcome_unknown`. A `sending` row older than 10 minutes turns into
`outcome_unknown` and is never sent again. A key reused for another recipient, agent or text is
`refused: idempotency_conflict` (SHA-256 of the request, never the text). Delivery goes through
the existing targeted-send path as the agent's own identity on Teams, as plain text without
mentions, cards or attachments, with the AI disclosure; it opens no subscription, scope or
membership. `runId`/`stepId` come from the Conductor action the call runs in, never from the
caller. Dry runs answer `would_deliver` and are logged.

The send log (`GET /api/v1/admin/runtime/installed/:id/direct-sends`) holds no message text, keeps 90
days and is purged with the person in the user purge. An update that newly declares
`direct_messages` or a channel for it needs the update confirmation (`adds_direct_messages`);
the grant narrows to what the installed version declares and is deleted on uninstall. Migration
`0140_operator_direct_sends.sql` (`plugin_direct_message_grants`, `operator_direct_sends`). No new
environment variable. Open: the policy editor and the send list in `idaria-admin`.

Review follow-ups (#2590): the service name is reserved for the kernel before plugins activate;
the sent text has Markdown and mention characters escaped and bidi/zero-width characters
removed; an unreadable stored policy answers `unavailable`; the rate per minute counts every send
the channel answered; replays, `in_flight` and `idempotency_conflict` are logged (the send list
marks a replay `replayed`); the consent surface fails closed without an agent check; deleting an
agent removes it from every grant; the user purge counts and reports `directSends`.
Second round: both kernel-held names (`operatorDirectSend@1`, `directoryPeople@1`) are reserved
where the service registry is built, before any plugin activates (a plugin taking the name at
boot made the kernel's `provide` throw and end `main()`); `&`, `<`, `>` go out as HTML entities,
bare web addresses stay as typed, and more invisible characters are stripped (soft hyphen,
U+061C, U+180E, U+2028/2029, U+2060–2064, tag characters); an agent delete stops with 503 and an
audit row when its direct-message grants cannot be cleaned up.

### Added

- operator direct send to directory people (ADR 0420) (#2590)

---

## [0.284.1] - 2026-12-08

### Fixed — the workflow builder finds a person under a misspelt name and asks (2026-12-08)

Live finding (names here fictional): an operator asked the builder to escalate to "Henrike Quasst"; the directory knows
"Henrike Quast". The builder proposed the matching template and the name was lost, because a
template proposal dropped people slots entirely, and a misspelt surname found nobody in the
directory anyway. The model now names a person for a template's people slot in
`templateProposals[].people`; the kernel checks the name and returns it as `personNames` (the
slot stays unmapped, ADR 0252), looks it up like a name in a human step, and when the whole
name finds nobody it searches up to three name parts and keeps the directory entries close to
the whole name (per word, in any order), marked `similar`. The turn answers with
`templatePersonSuggestions` and, for a name with only similar or no matches, `personQuestions`
("Meinst du „Henrike Quast“?") for the UI — not in the reply, which goes back to the model with
the history. Each query is searched once per turn and counts against the operator's `/people`
rate limit. Nothing is applied without the operator's choice. The turn route accepts an optional
`locale` for the question. No migration, no new environment variable.

The same change replaces a real employee's name in code comments, a builder prompt example and test
fixtures with fictional ones; `@idaria/channel-sdk` 0.3.30 carries the corrected comments (no type
or behaviour change).

### Fixed

- workflow builder finds a misspelt person and asks (#2591)

---

## [0.284.0] - 2026-12-08

### Added — workflow steps carry titles and phases, actions report typed results (ADR 0417) (2026-12-08)

A workflow step can carry a `label`, a `description` and a `phase`, a transition a `label`, and the graph a list of
`phases` and a `retention.personalDataDays` (1–365, default 90). They are display only: the
engine and the executor never read them; `validate()` checks phase references and text limits,
and the chat builder writes German titles through the new `set_phases` and
`update_transition` patches and `update_step`. A plugin action that declares `output_schema: "workflowActionResult@1"` returns
counts, positions (with a closed status list) and messages as `structured`; the kernel checks
the result (at most 256 KiB, unknown keys dropped), puts only the counts and the mode into the
run context and keeps positions and messages in `conductor_run_steps.result` (Conductor
migration 0018). New route `GET /api/v1/conductors/:slug/runs/:runId/items` (cursor paging);
the run trace shows a per-step overview. An invalid typed result fails the step with
`action_result_invalid` (its fallback runs when it has one, ADR 0419). Person fields of these results are removed after the retention by a
6-hour job, and at once for one person by the user purge (ADR 0186, counted as
`workflowPositions` and `workflowMessages`). `@idaria/plugin-api` gains the `WorkflowActionResult` types. No new
environment variable.

### ADRs 0389 and 0392: editorial redaction

ADRs 0389 and 0392 and one changelog fragment replace a personal name with a placeholder ("Henrike Quast"). Editorial redaction of personal data, owner exception 2026-12-08; the decisions are unchanged.

### Added

- workflow display fields and typed action results (ADR 0417) (#2583)

---

## [0.283.1] - 2026-12-08

### Fixed — notify-and-escalate no longer escalates an acknowledged incident (#2562) (2026-12-08)

The bundled Conductor template `notify-and-escalate` guarded its acknowledgement edge on
`stepResult.acknowledged`, but every answer path of a human step (Teams card, operator inbox,
run trace) sends `{ approved }`. The guard never matched, so every acknowledged incident took
the deadline fallback at once and asked the escalation role anyway. The edge `t-acknowledged`
now checks `stepResult.approved` equals `true`, like `expense-approval`. A missed deadline still
escalates, and so does an answer without `approved` (only the raw REST route can send one). A
declined acknowledgement (`approved: false`) still ends the run as
`approval_rejected_no_transition` (ADR 0130), as before. The template is now version 2, so a
workflow instantiated from the old version shows the template-update hint; its own copy of the
graph changes only when the operator applies the update or edits the guard. A catalog test now
checks that every guard on an edge out of a human step in a bundled template reads only
`stepResult.approved`. Tests: `middleware/test/conductorNotifyAndEscalateTemplate.test.ts`,
`middleware/test/conductorTemplateCatalog.test.ts`. No migration, no new environment variable.

### Fixed — human-step reminder comment matches the code (#2563) (2026-12-08)

The comment on `ConductorAwaitStore.listRemindersDue` said the holder of a human step is
notified when the await opens. Nothing sends that message: the first channel message is the
first reminder, one `reminderInterval` after the step opened, and a step without a reminder
interval appears only in the operator inbox. The comment now says so. Notifying on open, as
Spec 005 US5 describes it, is tracked in #2569. Comment only, no behaviour change.

### Fixed

- notify-and-escalate acknowledgement guard, await comment drift (#2572)

---

## [0.283.0] - 2026-12-08

### Conductor — failed actions are typed, take their fallback, and open a workflow incident (ADR 0419) (2026-12-08)

A scheduled or event-driven run that failed (for example a Pleo MCP sign-in that expired,
`auth_required` from ADR 0206) left a `failed` row in the run history and nothing else: no list
showed it, and the step's error path never ran because a throwing action ended the run before the
engine could route it. Now an action's failure is typed at the source: the MCP action invoker
throws `McpActionError` with the call's status, a plugin action may throw `ConductorActionError`
(new in `@idaria/plugin-api` 1.123.0, read by `conductorActionErrorCode`), and the executor
records `action_auth_required`, `action_unreachable`, `action_outcome_unknown`, `action_refused`,
`action_tool_error`, `action_plugin_error` or `action_result_invalid` (ADR 0417) instead of
`effect_threw`; `detail.mcpStatus` is kept only for an MCP action and a known status.
`runErrorCategory()` derives the class the UI shows (`auth`, `unreachable`, `refused`, `service`,
`plugin`, …). Every action failure message on the step row and the incident is bounded like a
channel plugin's (ADR 0406: one line, 300 characters, the kernel's sentence in place of anything
exception-shaped or carrying a URL or credential); the original is in the server log only.
**Behaviour change, also for existing workflows:** an action step that throws and declares a
`fallbackTransitionId` takes it, like an unmet postcondition; its result is
`{ ok: false, error: { code, category, message } }` where `message` is the kernel's fixed
sentence for the code (`runErrorSentence`), never the service's or plugin's text. The third throw
of a step ends the run even with a fallback (`ctx.stepFailures`, executor-owned). Agent steps are
unchanged. Conductor migration `0017_workflow_incidents.sql` adds `conductor_workflow_incidents`:
a non-manual run of a library workflow that fails, or completes only through a failed action's
fallback, opens or updates one incident per workflow, naming the failed step and action
(`stepId`, `actionId`, `mcpServerId`); repeat reports of a run, and late ones, do not count again;
a new failure clears the acknowledgement; a scheduled start that fails before a run exists opens
one as `start_failed`; the next clean run that started after the failure closes it; a resolved
incident is deleted 90 days later (6-hourly sweep). `GET /api/v1/operator/conductors` carries
`incident` per workflow, new are `GET …/conductors/incidents` and
`POST …/conductors/:slug/incident/acknowledge` (admin audit `conductor.incident_acknowledged`,
`acknowledged_by` = the operator's `users.id`); `incidents` is a reserved slug. Run and incident
error messages join the user purge (ADR 0186) in a follow-up. Migration guide in
`docs/upgrading.md`. No new environment variable.

### Added

- typed conductor action errors, fallback, workflow incidents (#2576)

---

## [0.282.0] - 2026-12-08

### Admin UI: workflows publish off, schedule time zones, phases and run results on the canvas

The admin UI pin moves to idaria-admin `fb4961c4` (idaria-admin#63, #64). Publishing a workflow from the chat or the designer no longer switches it on: it is published off and an "Aktivieren" step follows. A schedule trigger offers an IANA time-zone picker (kernel side #2565, ADR 0250). The workflow canvas draws the phases of ADR 0417 as bands with step and edge titles instead of technical ids, overlays the last or a chosen run on the nodes, and the run view shows a phase chain, paged positions with their status and history, the messages (or "would send to" in report mode) and a workflow incident banner with acknowledge (ADR 0419). Against a kernel without the new routes the views fall back to today's display; load errors are shown with a retry instead of an empty state.

### Added

- admin UI shows workflow phases and run results (#2587)

---

## [0.281.0] - 2026-12-08

### Added — `directoryPeople@1`: plugins resolve directory people by mail (ADR 0416, 2026-12-08)

A plugin that declares `permissions.directory: { resolve: [email] }` (and
`optional_requires: [directoryPeople@^1]`) turns mail addresses it already holds into people of
the synced Entra directory: mail first, the UPN only for an address nobody has as mail; one active
person or a typed reason (`not_found`, `ambiguous`, `inactive`, `invalid_email`); a directory that
cannot answer says why (`not_declared`, `no_directory`, `never_synced`, `invalid_request`,
`quota_exceeded`, `failed`). A person is named by `personId`, `tenantId` and `objectId` only.
`currentTurnPerson()` answers the active directory person the current turn answers, from the
kernel's record of the turn (new `AgentTurnIdentity.directoryPersonKey`, not a turn-scope field).
The facade reads the store only, is frozen per calling plugin, and no plugin may provide or wrap
the name (ADR 0408). After the security review of #2567 (finding 9) a plugin may ask about at most
`directory_resolve_daily_limit` (instance setting in `platform_settings`, default 2000, set by SQL
for now) distinct addresses per UTC day, counted in Postgres (migration 0142
`directory_resolve_quota`, hashed, survives restarts); repeats are free; each call logs counts,
never addresses, and a stale directory (a later sync failed) is logged as a warning. An update that newly declares
`permissions.directory` needs the operator's confirmation (reason `adds_directory`). New store
read `DirectoryStore.findByAddresses`; migration 0142 (`directory_resolve_quota`).
`PG_TEST_FLOOR` 969 → 974.

### Documented — CRM writes go through a preview draft bound to the asking person (ADR-0421) (2026-12-08)

byte5's sales team needs an agent that creates opportunities and adds notes in the Odoo CRM,
and `idaria-integration-odoo` is read-only by construction. ADR-0421 (Accepted) refines ADR-0005
for these tools: a propose tool stores a draft keyed by agent, conversation and the
caller principal of ADR-0032 and returns its preview; `odoo_crm_confirm` executes only the open
draft of the same person in the same conversation, within 15 minutes, once, never in the turn
that proposed and never unattended. Writes are limited to `crm.lead` `create` (opportunity,
first stage, tag `idaria`, a field allowlist) and `message_post` as an internal note
(`mail.mt_note`); no `mt_comment`, no `write`, no `unlink`. Writing is off by default
(`odoo_crm_writes_enabled`), runs over a second connection with a technical Odoo user, and goes
only to hosts in `odoo_crm_write_hosts` (default empty; a list of local hosts only blocks a
write to the host of the main connection). Odoo is the record, agent memory holds references.
Enforcement stays in the plugin until a kernel gate exists, a stated deviation from ADR-0005's
uniform enforcement, with the residual risks named in the record (among them: the key binds a
confirm to the asking person's turn, not to the author of the yes). Turn id and unattended mark
are read over the `turnContext` bridge, fail closed; the kernel follow-up is a `turnContext@1`
facade (ADR-0408). No code change in this repository, no migration.

### Docs — ADR 0417 (workflow display and typed action results) and ADR 0418 (curated MCP catalog, per-tool plugin grant) (2026-12-08)

Two records for the first production workflow ("request missing Pleo receipts"), text
only, no code. ADR 0417: optional display fields on the workflow graph (`step.label`,
`step.description`, `step.phase`, `graph.phases`) that the engine never reads; a plugin action
that declares `output_schema: "workflowActionResult@1"` returns a typed result (`summary`,
`items` with a closed status list and `history`, `messages`), bounded to 256 KiB, kept in the
step log and read through its own paged route, while the run context gets only `counts` and
`mode`; person fields leave a run after `graph.retention.personalDataDays` (1 to 365, default
90) and the numbers stay; the user purge of ADR 0186 gains the step log as a layer. ADR 0418:
remote MCP servers are offered from a curated catalog that lives only on the Hub
(`/registry/mcp-catalog.json` on `registry.idaria.ai`, no copy in the core) and is confirmed
against the server's metadata (RFC 9728/8414) before it is shown as checked; a five-step
connect wizard whose test route calls only the entry's reading test tools; a plugin's MCP
grant names tools on the grants surface of ADR 0407, and a `plugin_only` server is closed to
agents and to direct `mcp:<server>:*` actions; new setting type `mcp_server`. Rejected options
are recorded in both. No migration and no environment variable in this change (reserved for
the implementing changes: Conductor 0018, Core 0141).

### Added

- directoryPeople@1 resolves directory people by mail (#2577)

---

## [0.280.0] - 2026-12-08

### Added — ADRs 0415, 0416 and 0420 and their contracts: operator direct send, turn uploads, directory facade, value slots (2026-12-08)

Three decisions for operator processes that follow up with colleagues (first use: missing
receipts), recorded together with the types they bind. Nothing runs differently
in the kernel yet; the implementations follow in their own pull requests.

- **ADR 0420:** an operator process (a Conductor action or a job of a plugin) lets an agent
  write a first private message to a directory person only on an operator grant
  (`permissions.direct_messages`) with a policy: agents, recipients (a list or the directory),
  a daily limit per recipient, a daily total, a rate, a delivery window. A send is reserved
  before it goes out, so a repeated or parallel request never writes twice and a send cut off by
  a crash is reported `outcome_unknown` instead of being sent again. Outcomes are typed
  (`app_not_installed`, `blocked`, `user_not_found`, `outside_window`, …) and logged without the
  text.
- **ADR 0415:** a plugin tool reads, through `turnUploads@1`, the files a person hands over in
  the message its turn answers or in a reply to a message of that plugin; never the chat's
  history and nothing from before the plugin was assigned to the agent. The bytes never reach a
  model. An upload a plugin read ends when the plugin releases it, or 14 days after the read;
  every other upload stays as today unless the operator sets `chat_upload_retention_days`.
  Supersedes ADR 0005 in part: a file handed over for exactly one record of the sender is its
  own confirmation.
- **ADR 0416:** plugins resolve mail addresses to directory people through the facade
  `directoryPeople@1` (mail, then UPN; a typed reason for every miss; a daily quota) and ask it
  for the directory person of the current turn; workflow templates gain value slots
  (`slot:value:<key>`: duration, schedule with time zone, number, choice, person).

`@idaria/plugin-api` goes to 1.122.0 (additive): `operatorDirectSend.ts`, `turnUploads.ts`,
`directoryPeople.ts` and `NativeToolCallContext.replyToMessageId`.
`@idaria/conductor-core` exports the value-slot declaration types (`templateValueSlots.ts`).
No migration, no new environment variable.

### Added

- plugin-api contracts for ADRs 0415, 0416, 0420 (#2567)

---

## [0.279.1] - 2026-12-08

### Admin UI: switching an MCP server to service delegation asks first

The admin UI pin moves to idaria-admin `0e9cea3c` (idaria-admin#62, fixes idaria-admin#61): switching an MCP server to "Dienst" (service delegation) in the server view or the workbench chat card now opens a confirmation that names the server-wide effect and only then sends `confirm: true`, as ADR 0208 requires. Before, the switch failed with 409 `delegation_confirmation_required` and a shared service sign-in could not be set up from the UI. Refusals stay in the dialog with the MCP error text, and a failed reload after a successful switch is shown separately.

### Fixed

- admin UI confirms MCP service delegation (admin#62) (#2573)

---

## [0.279.0] - 2026-12-08

### Conductor: a cron trigger can name its time zone

A cron trigger in a workflow graph takes an optional `timezone` (IANA name). Publishing stores it with the schedule, so "weekdays 9:30 Europe/Berlin" no longer shifts with daylight saving time. Without the field the stored zone is kept and a new expression starts in UTC, as before (ADR 0250). Only IANA names are accepted (no offsets or abbreviations), a zone on a non-cron trigger is refused, and unknown zones and one expression with two zones are refused at publish (`invalid_cron_timezone`, `conflicting_cron_timezone`). The builder agent is told about the field.

### Added

- conductor cron triggers can name their time zone (#2565)

---

## [0.278.0] - 2026-12-08

### Changed — canvas publishing is a grant; system modules bring no model-facing tools (ADR 0413) (2026-12-08)

An agent with a grant set is offered a plugin's tools only when that plugin is granted to it,
and only capability plugins can be granted. The canvas helper `@idaria/ui-orchestrator` is a
system module and registered the canvas publish tools itself, so, apart from grant rows written
before #2054, no named agent was offered them: canvas views stayed unfilled and no refresh recipes were recorded (idaria#2510).
ADR 0413 decides that a system module brings no model-facing tools; the canvas publish tools
move into the capability plugin `@idaria/canvas-publish` (`idaria-ui-support`), which operators
grant per agent and which forwards to the helper's new `canvasPublish@1` service. The helper
reads `offeredToolNames()` of the envelope's agent and answers a new view as chat with a hint
when no canvas-output tool is offered, instead of an empty canvas. In the kernel,
`ctx.tools.register` from a system module still registers the tool (published helper versions
call it as their own tool) and logs it once per plugin and tool
(`src/platform/systemModuleTools.ts`). Upgrade notes in `docs/upgrading.md`. No migration, no
new environment variable, no plugin-api change.

### Added

- canvas publishing is a grant (ADR 0413) (#2560)

---

## [0.277.3] - 2026-12-08

### Fixed — a plugin cannot take a helper or MCP tool name (#2554, ADR-0393) (2026-12-08)

Follow-up of #2511. Besides its fixed tool names, the kernel builds tool names at runtime and
skips a name that is already taken: the helper tools `ask_<slug>` with their deferred
`ask_<slug>_start` / `_status` / `_list`, and the MCP tools `mcp__<server>__<tool>`. A plugin
that registered such a name first took precedence over the kernel's tool. `ctx.tools.register`
and `ctx.tools.registerHandler` now refuse every name that starts with `ask_` or `mcp__`
(`RESERVED_KERNEL_TOOL_NAME_PREFIXES` in `src/platform/reservedKernelToolNames.ts`), for bundled
modules too, because none provides one; the Builder refuses the same names in a spec. The shape
is reserved rather than the live names, because which helpers and MCP servers exist changes at
runtime. No plugin in the idaria repositories registers such a name. No migration, no new
environment variable.

### Security — the kernel bounds failure text from channel plugins (ADR-0406) (2026-12-08)

ADR 0406 (channel plugins report a failure as a code and a fixed sentence) is Accepted, with its
kernel half. Every failure string a channel provider hands the kernel now passes
`boundChannelErrorText` (`src/channels/channelErrorText.ts`) before it is stored, shown or given
to a model: one line, cut at 300 characters, withheld when it looks like a raw error or a record
dump (the ADR 0078 check) or when it carries a URL, a bearer credential or an HTML page, replaced
then by `the channel reported <code>` and logged without the text. Codes that are not lower
snake case (one optional namespace segment, `graph.forbidden`) become `channel_error`, and an
`unreachable` outcome is rebuilt from code and message only. A provider that throws is never
quoted: the caller gets the kernel's sentence, the server log the original. Covered: conversation
send, card update and reaction (`conversationSendService`), targeted and own-identity direct
sends, the Conductor say step, roster reads (`rosterRegistry`, once for every reader), people
search, readiness reports and consent repair (`SessionCapabilityHub`, once for
`sessionCapabilities@1`, the scoped readiness check and the conversation-message hub), team
co-invitation and removal, room access, and the own-bot registration and status (state limited
to `running`/`stopped`/`unknown`). The kernel's own timeouts stay readable.

`@idaria/channel-sdk` 0.3.29 adds the optional `ConversationRoster.statusCode` and states the rule
on `AgentIdentityRefusal.message`, `AgentIdentityStatus.detail`, co-invite `detail` and
`statusDetail`; `@idaria/plugin-api` 1.121.1 states it on the `unreachable` outcomes of
`conversationSend` and `targetedSend` (documentation only). The plugin guides
(`middleware/assets/boilerplate/{integration,tool}/CLAUDE.md`) carry the rule. Open: the
role-source aggregation in the channel SDK (`safeRolesFor`) still quotes a throwing source; the
channel plugins replace their raw texts in their own patch releases. No migration, no new
environment variable.

### Documented — an LLM-free canvas answer is not a recorded turn (ADR-0414) (2026-12-08)

ADR-0074 said a fast-lane hit is recorded as a turn through the session logger, and that the
canvas runs the same service. The kernel's fast-lane wrapper records its hits; the canvas helper
(`@idaria/ui-orchestrator`) answers its LLM-free turns itself (fast-path hit, row details,
recipe variant, learned in-place plan) and has recorded nothing since ADR-0302 took the session
logger off the `chatAgent@1` bundle (ui-support#11, removed in ui-orchestrator 0.6.2). ADR-0414
records the code as the decision: only the kernel records turns, an LLM-free canvas answer is a
view and not a turn of the agent's record, and recording it later would be a kernel change with
its own ADR. ADR-0074 is superseded in part. ADR-0406 (channel plugins report a failure as a
code and a fixed sentence) and ADR-0409 (a turn's identity is the kernel's) are Accepted. No
code change, no migration.

### Fixed

- bound channel error text (ADR 0406), reserve tool names (#2554) (#2561)

---

## [0.277.2] - 2026-12-08

### Fixed — plugin-facing services follow ADR-0408 and ADR-0409 (2026-12-07)

Four follow-ups of #2498 and #2549. **Graph read boundary (#2551):** the
bounded graph services, the node viewer, the process tools and the kernel's
`query_knowledge_graph` read the turn's graph read boundary, shield and privacy
handle from the kernel's record of the agent turn, which the memory binding now
also writes, instead of the turn scope a plugin can run code under; a boundary
only in a scope is none (ADR-0044, fail closed), a scope may add a shield but
never lift one. **`agentEnvelope@1` (#2550):** a
system module gets the `chatAgent@1` facade for the agent, never the kernel
agent; the user comes from the kernel, the module's scope identity and
`fastLaneCall` are not taken. The facade now starts the kernel stream at its
first advance, so the canvas helper's `canvasSentinelSink`, set right after
`chatStream` returns, reaches the turn again (lost on the `chatAgent@1` path
since #2549). **`routinesIntegration@1` (#2552):** handed out per calling
plugin; routine turns, proactive senders, delivery refs and card actions are
refused unless the caller is a channel plugin holding the channel (`web` and
`http` are the kernel's). A holding channel plugin keeps stating
`canTargetOthers`, as documented; no other plugin can.
**`graphPool` (#2527):** a plugin that is not bundled borrows it as a facade
(`query`, `connect`; a client with `query`, `release`, closed after
`release`) instead of a Proxy with hidden members; the model gateway wrappers were checked and wrap provider
plugins' objects only. No plugin-api or channel-sdk type changes; the Hub
plugins that use these services use only the members that remain.

### Fixed

- plugin facades and kernel graph boundary (ADR 0408/0409) (#2558)

---

## [0.277.1] - 2026-12-08

### Security — unzipper lifted to 0.12.5 (GHSA-2756-j7rr-9464) (2026-12-08)

The advisory published on 2026-12-07 (high, CWE-22, `unzipper` up to 0.12.3) failed the
required `audit (high+critical block) (middleware)` check for every core PR. `unzipper` reaches
the middleware only through ExcelJS 4.4.0 (latest), which declares `^0.10.11`; a new `overrides`
entry in `middleware/package.json` resolves it to 0.12.5. The lockfile drops `fstream`,
`rimraf` 2 and the other 0.10 dependencies, lifts `bluebird` from 3.4.7 to 3.7.2 (used only by
`unzipper`) and adds `node-int64` and a nested `fs-extra` 11.3.1. The vulnerable code was not reachable:
it sits in `unzipper.Extract`, ExcelJS calls only `unzipper.Parse` from its streaming
`WorkbookReader`, and the kernel reads workbooks with `workbook.xlsx.load` (JSZip). Archives
the kernel writes to disk go through `src/plugins/zipExtractor.ts` (yauzl). The guard test
`test/unzipperAdvisoryGuard.test.ts` keeps the lockfile at 0.12.4 or later and kernel source
(`src/`, `packages/`, `sidecars/`, `scripts/`) off `unzipper` and the ExcelJS streaming reader,
which with `unzipper` 0.12 also stops early on small workbooks. No audit exception, no migration, no new
environment variable. The desktop workspace already resolves `unzipper` 0.12.5 (dev only).

### Fixed

- lift unzipper to 0.12.5 (GHSA-2756-j7rr-9464) (#2559)

---

## [0.277.0] - 2026-12-07

### Admin UI: sign-out clears other accounts' chat caches, Teams connect card, grant revisions

The admin UI pin moves to idaria-admin `592ec000` (idaria-admin#57–#60): signing out clears the chat caches of every account on the installation (closes the residual risk "caches of other accounts" noted in ADR 0397), a "Connect Microsoft Teams" card appears where ADR 0398 hides the Teams surfaces (ADR 0412), the grants panel sends the expected revision and reloads on `runtime.grants_revision_conflict`, the update dialog explains `becomes_system_module`, and closing the workforce dialog aborts the plan request.

### Added

- admin UI clears other accounts' chats on sign-out, Teams card (#2556)

---

## [0.276.4] - 2026-12-07

### Fixed — a plugin cannot take a kernel tool name (#2511, ADR-0393) (2026-12-07)

The kernel registers its own tools when the first agent is built and skips a name that is
already taken, so a plugin that activated earlier could register one of these names first and
the tool then counted as that plugin's. `ctx.tools.register` and `ctx.tools.registerHandler`
now refuse every kernel tool name (`KERNEL_NATIVE_TOOL_NAMES` and every classified kernel
tool, `src/platform/reservedKernelToolNames.ts`), also while it is still free; the plugin's
activation fails with `ReservedKernelToolNameError`, like a duplicate name, and the tools it
registered before are rolled back. Only the bundled module that provides the tool by design
still registers it (`memory` from `@idaria/memory` and `@idaria/memory-postgres`); the origin
comes from the catalogue, so an upload or local-dev package that reuses a bundled id is
refused. The Builder refuses the same names in a spec (`isReservedToolId`). The tools of
bundled plugins whose results the Privacy Shield hands over unmasked (`render_diagram`,
`create_xlsx`, `create_docx`) are reserved for their providers the same way, and the shield
applies that exemption only to a call the provider's own registration served
(`PLUGIN_PROVIDED_EXEMPT_TOOLS`, `isInternExemptCall(name, input, servedBy)`). No plugin in the
idaria repositories registers such a name. No migration, no new environment variable.

### Fixed

- reserve kernel tool names in ctx.tools.register (#2555)

---

## [0.276.3] - 2026-12-07

### Fixed — workforce plan: correction issues are data, every run is audited (#2534, #2533) (2026-12-07)

The correction round of the workforce planner sends the check issues of the previous answer
inside its own `<workforce_data_…>` block (`previous_answer_issues`); only the fixed
instruction stays outside. Issue messages quote plan values that may come from third-party
inventory texts, so they are data like the inventory and the request. The audit entry
`workforce.plan_generate` is now also written for runs that are aborted (client left,
operator job cancelled or out of time) or fail (planner timeout, model error, unreadable
answer, inventory or draft too large): `outcome` (`generated`/`aborted`/`failed`),
`error_code` and `attempts` (model calls started, `0` when none was made), next to the model
and the prompt's length and SHA-256 as before; the prompt text stays out.

### Fixed — plugin tabs load in Teams on the web (#2504) (2026-12-07)

The `frame-ancestors` list `withIframeSafeHeaders` sets for plugin pages under `/p/` lacked
`https://*.cloud.microsoft`, the domain Teams on the web (`teams.cloud.microsoft`), Outlook
and the Microsoft 365 app move to, so a plugin tab showed "refused to connect" there; desktop
Teams was not affected. The list now follows Microsoft's table for Teams tabs: Teams,
`*.cloud.microsoft`, `*.office.com`, `outlook.office365.com`, `*.microsoft365.com` (the
pre-release `outlook-sdf.*` hosts stay out). `@idaria/plugin-ui-helpers` 0.2.1; plugins run
against the host's copy (ADR-0405), so the kernel release fixes installed plugins without a
plugin update. The datasetCellCrypto tamper test flips bits in the decoded token instead of
its base64 text, which was flaky (#2505).

### Fixed — plugin `ctx.mcp` connects to http/sse servers like the runtime (#2543) (2026-12-07)

A plugin's `ctx.mcp` call built its connect config from the raw `mcp_servers` row, so
non-secret `{placeholder}` values were not filled into the endpoint and static headers of an
http/sse server: the call went to the unfilled template, and the connect guard checked the
template instead of the URL the runtime dials. The kernel's `mcp` host service now builds the
config from the stored row by server id with `mcpRowToConfig` (`pluginMcpConfig`), for every
transport (stdio argv as in #2531); the plugin supplies nothing but the id, and a missing or
disabled server is refused (`services/pluginMcpHostService.ts`). A row's `privacyBypass` stays
out of the plugin's config; it never decided a plugin call: the server flag covers that
server's own tools in a turn, and a plugin's `ctx.mcp` result follows the plugin's own
privacy mode (ADR-0092, owner decides).

### Docs — Hub publish path and "signed ZIP" wording (#2544) (2026-12-07)

`docs/creating-plugins.md` (§0, §8 and the reference list) pointed at `hub/app/api/publish/route.ts`
and `hub/.env.local`, a directory this repository does not have; the Hub lives in its own
repository `byte5ai/idaria-hub`, and the paths now say so. The ADR index row of ADR-0001 notes
that "signed" there means SHA-256-pinned: no publisher signature exists (the record's own
implementation note says the same; its body is unchanged).

### Fixed

- core follow-ups (workforce audit, Teams web tab, ctx.mcp) (#2553)

---

## [0.276.2] - 2026-12-07

### Fixed — broad-reach entry binding, team revision, install notes per request (#2513, #2515, #2516, ADR-0410) (2026-12-07)

Three follow-ups of the #2459 review. **Default-agent confirmation binds its entry (#2513):** the
`default_agent` check of `PUT /api/v1/operator/default-agents` names the entry
(`target: { principal, channel_type }`, in the 409, its message and the
`agent.broad_reach_default` audit), and `confirmToken` binds it. The token prefix moves to
`brc3:`; a `brc2:` token, or a token shown for another entry of the same agent, is answered with
a fresh refusal (`staleConfirmation: true`). **Team member add claims the revision in the store
(#2515):** `PUT …/team/members/:member` claims the lead's `team` revision inside the transaction
of `AgentTeamStore.addMember`, after the store's own cycle check (`claimConfigRevisionWith` in
`@idaria/orchestrator`); a refused or no-op add moves no revision, a stale revision writes no
edge. **Operator install note per request (#2516):** `OperatorInstallIntents.note()` returns an
id; a provisioning run that ends without installing voids only the note of its own request, and
a run that ends `installed` for a room that was already recorded (`alreadyInstalled: true` from
the runner) voids its note at once instead of after ten minutes. ADR-0410 also records the owner
decision on #2517: the broad-reach lock stays per kernel process while one instance runs one
kernel; the database-wide serialisation belongs to the ADR that allows several. Operator UI
follow-up: show `target` in the confirmation dialog (`byte5ai/idaria-admin`).

### Fixed

- broad-reach entry binding, team revision, install notes (#2547)

---

## [0.276.1] - 2026-12-07

### Fixed — a turn's agent and person are the kernel's, not the plugin's (#2507, #2525, #2526, ADR-0409) (2026-12-07)

The agent turn the kernel opens (`openAgentTurn`, and `actingAgent` for the fast lane) now
carries the identity established at turn start: agent slug, user, canonical user, account
and MCP key. `ctx.tools.invoke` runs a handler with exactly that identity (a named agent's
slug for a system module, none for a call on no agent's account), and the readers that
decide reach or ownership read it instead of the shared turn scope: `ctx.memory` and the
plugin memory tool, `ctx.mcp`, `manage_routine`, the trigger tools, `deliver_data`, the
credential broker and process memory. A turn a plugin states through `chatAgent@1` keeps
`userId` only when the plugin holds the turn's channel (its origin passed the ADR-0302 check,
or it is a channel plugin stating none); otherwise the user is the kernel's (the agent turn,
or the turn the dispatcher handed to a channel's service such as the canvas helper) or none.
Neither `chatAgent@1` nor `CoreApi.handleTurnStream` lets a turn inherit the identity fields
of the scope the plugin called from. `CoreApi.handleTurnStream` refuses a turn that states
another channel's origin (it used to run with the origin dropped) and an API-key sender from
any channel but `@idaria/channel-api`. `fastLaneCall` is never taken from a plugin; only the
kernel's fast-lane wrapper sets it. The raw `mcp` service is kernel-only (plugins use
`ctx.mcp`) and `consultation` bundled-only; the kernel's MCP token provider takes the MCP
identity of an agent turn from the turn, not from its scope. On the subscription-CLI runtime
plugin memory of a CLI agent's turn now lives in that agent's namespace, as in-process; notes
written to the `default` tree before are not moved. No SDK type change, no migration, no new
environment variable.

### Fixed

- kernel identity in turns and plugin-stated turns (#2549)

---

## [0.276.0] - 2026-12-07

### Changed — `TigrisStore` and `isNotFound` move into `@idaria/plugin-api` 1.121.0 (ADR 0405, #2493) (2026-12-07)

The contract of the `tigrisStore` service (`TigrisStore`) and its not-found check (`isNotFound`)
move from `@idaria/diagrams` into `@idaria/plugin-api`, which goes to 1.121.0. This implements
ADR 0405 decision 2: a plugin that needs a symbol from a kernel package gets it from one of the
four SDK packages on npm. `idaria-channel-teams` is the plugin that imports both; with this
release it builds without a core checkout for them. `@idaria/diagrams` re-exports both
symbols, so kernel code and older plugin builds keep working; nothing runs differently.

### Added

- **plugin-api**: move TigrisStore and isNotFound into the SDK (#2546)

---

## [0.275.0] - 2026-12-07

### Admin UI: refused stdio MCP environment keys are shown

The admin UI pin moves to idaria-admin `5ce582cc` (idaria-admin#56). The MCP server list and detail show environment keys the kernel refuses (ADR 0402, idaria#2542) with a way to remove them, the import dialog names the refused key, and discovery explains `config_env_unavailable`.

### Added

- admin UI shows refused stdio MCP env keys (#2548)

---

## [0.274.7] - 2026-12-07

### Fixed — every redirect hop of guarded outbound requests is checked (#2518, #2519, #2520) (2026-12-07)

Follow-ups of #2502, which made `ctx.http` check every redirect hop. The plugin egress guard
now does the same for a plugin's own global `fetch`: it follows a redirect hop by hop
(`platform/httpRedirect.ts`, at most 10 hops) and checks each hop against the plugin's network
permission before anything is sent to it (`enforce` refuses, `observe` records). A plugin's own
`fetch` therefore stops after 10 hops instead of the standard's 20. The guard reads a plugin's
`fetch` input once (a `Request` is rebuilt with the platform's constructor), so the URL and
redirect mode it checks are the ones sent; the body of a `Request` input stays a stream, so a
307/308 hop with such a body fails, as the Fetch standard says (`fetch(url, init)` with a string
or bytes body still repeats it). A caller's own
`redirect: 'manual' | 'error'` and `Request` inputs keep working; the kernel's own requests are
unchanged. Conductor webhooks (lifecycle dispatcher and `webhook.post`) follow redirects the
same way, each hop checked like the first URL, so body and signature header never reach a
refused hop; an endpoint that redirects from http to https keeps working. The shared hop loop
(`followRedirects`) now also drives `ctx.http`. The OpenAI-compatible transcription and
embedding adapters send with `redirect: 'error'`, so requests go to the declared host only
(ADR 0200): `@idaria/transcription-adapter-openai` and `@idaria/embedding-adapter-openai`
0.1.2. Operators: a webhook endpoint that redirects to a private or loopback address now fails
the delivery. No migration, no new environment variable.

### Docs — plugin isolation and the Microsoft operator UI recorded (2026-12-07)

Two owner decisions are now records. ADR 0411 keeps every plugin in the kernel's process and states the trust model: a plugin is trusted code with the kernel's privileges, so installing one means trusting its publisher like the kernel itself; the in-process controls (facades, grants, egress guard) guard against mistakes, not against hostile code. A new ADR revisits the rule before a third-party publisher's plugin can be installed from the default registry, at the latest by 2027-06-07; `docs/security-architecture.md` §4 carries the trust sentence (#2528). ADR 0412 keeps ADR 0398: the Microsoft screens stay in the core UI, reviewed by 2027-06-07 (#2535), and where ADR 0398 hides the Teams surfaces (no Microsoft 365 connector) the operator UI shows one "Connect Microsoft Teams" card that links to the catalogue entries of the missing plugins (byte5ai/idaria-admin#55, built in the admin repo). No code changes.

### Fixed

- check every redirect hop of guarded outbound requests (#2540)

---

## [0.274.6] - 2026-12-07

### Fixed — plugin sandboxes and the kernel-capability grant: ownership, teardown, bounded reads (2026-12-07)

Follow-ups of ADR 0407 (#2521–#2524, idaria-admin#51, kernel part).

- **Publish ownership and turn-less calls (#2521).** Without a `GrantStore`, `publish` and `publish_rollback` ran without the ownership check, so any scope could roll back or redeploy another scope's app. The access-checked wrappers now always run; without sharing only the owner passes. `execute`, `publish` and `publish_rollback` resolve their scope through one helper (`resolveSandboxScopeKey`) and refuse a call outside any turn unless the kernel states the scope, instead of putting every turn-less caller into one shared `unscoped:no-turn` sandbox. Operator-visible consequence: without a `GrantStore`, an app whose version 1 was published under `unscoped:no-turn` (or a one-off `unscoped:<turnId>`) can no longer be republished or rolled back by another scope; publish it under a new `appId`.
- **Plugin sandbox teardown (#2522).** Uninstall, a fresh install under the same id, and every end of the `kernel:sandbox` grant (revoke on the consent surface, or an update that drops or asks anew for it) remove the plugin's own container (scope `plugin:<id>`), best effort and logged. A container that cannot be removed stays listed in `/admin/sandboxes`. The `docker rm` step is shared with that admin view (`removeSandboxContainer` in `@idaria/sandbox`).
- **Grant read (#2523).** The tool-invoke gate reads the operator's grant only for a call on the plugin's own account (no agent decides it), and gives up after 2 s (`KERNEL_CAPABILITY_GRANT_READ_TIMEOUT_MS`): a failed or slow read refuses the call with the usual reason and logs why.
- **`onMigrate` (#2524).** The migration context is built without the grant store, so kernel capabilities are not available in `onMigrate`, which runs before the operator granted the new version. Boilerplate guides and ADR 0407's More Information say so.
- **Stale grants panel (idaria-admin#51, kernel part).** `GET …/installed/:id/grants` answers `revision`, a digest of the consent on record. A `PUT` that sends it back as `expected_revision` is refused with 409 `runtime.grants_revision_conflict` (`expected_revision`, `current_revision`, the ADR 0216/0277 shape) when the consent changed since, and with 503 `runtime.grants_unreadable` when it cannot be read; a `PUT` without it behaves as before. The admin UI still has to send it.

No migration, no new ENV variable.

### Fixed

- sandbox and kernel-grant follow-ups of ADR 0407 (K4) (#2541)

---

## [0.274.5] - 2026-12-07

### Fixed — stdio MCP config: per-argument values, fail closed, import check (#2529–#2532, ADR-0402) (2026-12-07)

Follow-ups to the stdio config check (#2414, ADR-0402). Config values are now substituted
into a stdio command line after it is split into arguments (`McpServerConfig.argv`, built by
`mcpRowToConfig`), so a value with spaces, quotes or shell characters stays one argument and
can no longer change how the command is split; one value is never several arguments any
more, and an argument only an empty value made empty is left out as before. Plugin
`ctx.mcp` calls to a stdio server get the same argv from the stored row, because the child is
shared with the runtime. Discover reads unfilled placeholders from the stored template, so a
value that contains braces (JSON) is no longer reported as an unfilled placeholder, and a
placeholder is filled only from the config's own keys (#2531). When the environment of a stdio server's config cannot be
resolved (a Vault or database read fails), no process is spawned: the connect fails with
`config_env_unavailable` instead of starting without those variables; a child that is
already running keeps serving. The cause is logged, Discover answers `502
mcp_discover_failed` with the code, a tool call returns a failed outcome (#2530).
Marketplace import runs the ADR-0402 schema check on a stdio entry's environment variables
and refuses a reserved or malformed name with `422 invalid_mcp_config_schema` (`code`,
`key`) before anything is stored (422 like the other catalog-content refusals; the operator's
own save stays 400). The registry self-heal of old imports does not store a refused schema,
and Discover answers the same 422 (#2532). The MCP server node gains `refusedEnvKeys`
(`[{ key, reason: 'reserved' | 'invalid' }]`, empty for http/sse), so the operator UI can
name the key that keeps a server from starting (#2529; the UI part follows in
idaria-admin). See `docs/upgrading.md`. No migration, no new environment variable.

### Fixed

- stdio MCP config per argument, fail closed, import check (#2542)

---

## [0.274.4] - 2026-12-07

### CI `PG_TEST_FLOOR` raised to 969

The Postgres test floor moves from 952 to 969, the count main now runs (ran=969, skipped=0 in CI run 47808787403). The Sweep 5 merges added Postgres tests the old floor did not hold.

### Fixed — CLI agents and the stream's `error` follow the chat() failure contract (2026-12-07)

Two gaps of ADR 0404 are closed. Agents on the subscription CLI (`CliChatAgent`) now end a turn the way in-process agents do: a bridge tool that returned without an error counts as committed at the loopback dispatch, and a CLI failure after that resolves `chat()` with the localized turn-incomplete notice plus `degraded`, `committedTools` and `correlationId` (the stream ends in the same degraded `done`), with the language-free marker persisted as the turn's row (`recordDegradedTurn`, log label `cli emergency done`). A bridge call still running when the CLI dies is waited for briefly and otherwise counts as committed (its outcome is unknown); an answer Privacy Shield v4 had already rendered stays the answer; a CLI sub-agent's degraded turn reaches the calling model as "these tools already ran, do not repeat them" without a re-prompt. A CLI failure with nothing committed rejects with `ChatTurnError` (reference = the CLI turn id; stage `limit` for the idle and turn timeouts and `error_max_turns`, `model` for another `is_error` result, else `internal`); stderr and CLI text stay in the server log, the row keeps only its first line. The stream's `error` event no longer carries the thrown text: its `message` is a fixed DE/EN sentence with stage and reference (`composeTurnFailedText`) on both runtimes, and the degraded `done` goes out without `runTrace.error`. The original rides the event server-side only (`turnFailureCauseOf`), so the operator status card keeps its class and detail. A failure the web-chat routes or the public NDJSON API catch themselves is answered with the fixed sentence and a reference minted and logged there. Note: the operator UI derives its provider-error hints from the raw text and shows the generic text until it reads `stage`.

### Sweep-5 ADRs accepted

ADRs 0393–0402, 0407 and 0408 move from Proposed to Accepted. Their changes (plugin tool grants, credential broker use, plugin TLS trust, password policy, chat cache scoping, Microsoft feature gating, abort signal, workforce plan, serialised reach checks, stdio env validation, operator grant for kernel capabilities, contract facades) have landed on main.

### Fixed

- CLI agents and stream errors follow the chat() contract (#2503)

---

## [0.274.3] - 2026-12-07

### Fixed — two turns written in the same millisecond stay two records (2026-12-07)

A turn's id is its conversation and its time to the millisecond, and the knowledge graph
upserts by that id. Two turns of one agent in one conversation that were written in the same
millisecond therefore shared one record, and the later turn's text stood where the earlier
one's had been. `SessionLogger` now times a turn one millisecond past its last stamp when the
clock has not moved on, so every turn keeps its own record, in the transcript and in the
graph alike. A `time` a caller passes itself (recording ingest) is taken as given, and a
clock that was set back by more than a second is followed instead of holding the old time.

This was the cause of the intermittent failure of
`test/consultation/leadSeesTeamContributionE2e.test.ts` (#2512): its two rounds run within a
few milliseconds, and when both fell into the same one, the second round's answer appeared on
the first round's turn. The people egress check ran and refused in every run. The test now
has a case that holds the clock still, and `test/sessionLoggerTurnStamp.test.ts` covers the
logger. No migration, no new setting.

### Fixed

- two turns written in the same millisecond stay two records (#2539)

---

## [0.274.2] - 2026-12-07

### Fixed — the delegated Teams sign-out says what it does (2026-12-07)

`DELETE /api/v1/operator/teams/sign-in` deletes the stored token set and now also answers `tenantGrant: 'unchanged'` and, when the connector names one as an absolute `https:` URL, `adminConsentUrl`: nothing is revoked at Microsoft, and the tenant's consent is withdrawn by hand (ADR 0403, byte5ai/idaria-m365-connector#13). `remote` is rebuilt from the contract's fields (`outcome`, `note`, `adminConsentUrl`); the kernel's mirror of it had the wrong shape (`{ revoked, reason }`). The kernel calls the new connector method `forgetLocalDelegatedTokens` (connector 0.15.0) and falls back to the deprecated `revokeDelegatedSignIn`; delegated catalog publishing no longer depends on either, only on the five methods that do the work. A `DelegatedTokenExpiredError` is refreshed silently only when `recoverableByRefresh` is literally `true`; the fallback on `reason` is gone, since every published connector sets the boolean.

### Fixed

- delegated Teams sign-out says what it does (ADR 0403) (#2491)

---

## [0.274.1] - 2026-12-07

### Security — plugin-facing kernel services expose only their SDK contract (2026-12-07)

`chatAgent@1` and `channelResolver@1` now reach plugins as facades with exactly the members of their SDK contract instead of wrappers that forwarded the kernel object (ADR 0408). A plugin's chat agent has `chat`, `chatStream`, `holdsContentUntilVerdict`, `offeredToolNames` and `offeredToolDefinitions`; tool definitions are copies, and their `invoke` repeats the checks a model turn makes on that tool, now also for a sub-agent's own tools. A plugin's channel resolver has `resolve` and `resolveAgent`; an answer carries only the fields of `ChannelResolveResult`, and the route context is read once as plain strings. A turn a plugin states is read once into plain data before its origin is checked, and a plugin can no longer `replace` a service the kernel decorates (`chatAgent`, `channelResolver`, `processMemory`, `bulkPromotion`), and only the agent runtime may provide `chatAgent` and `channelResolver`. The kernel's own reads are unchanged. Published channel plugins read only these fields and need no update. A test (`pluginServiceFacades.test.ts`) keeps both facades to their contract.

### Fixed

- plugin-facing kernel services expose only their SDK contract (#2498)

---

## [0.274.0] - 2026-12-07

### Admin UI pin: sweep-5 operator UI changes

The shipped operator UI (`byte5ai/idaria-admin`) moves to `71480029`. The web chat keeps its cache per installation and account, and shows the failure stage instead of the core's raw error text. Workforce plans show filled fields without a checkbox. Microsoft features appear only where the kernel reports them. Manually created stdio MCP servers get environment variable fields. Plugin settings gain TLS trust per host and a request budget. The access settings follow the kernel's password policy (ADR 0396). The reach view follows ADR-0366. Credential asks and grants show the agent binding and declared service, and the operator can confirm kernel capabilities a plugin runs without an agent.

### Added

- admin UI with the sweep-5 changes (#2506)

---

## [0.273.1] - 2026-12-07

### Fixed — an approved credential ask can now be used (#2383, ADR-0394) (2026-12-07)

An owner could approve an agent's ask for a `personal` credential, the approval was recorded,
and the agent's next `credential_request` was still refused: the broker served `service`
credentials only, and nothing else read the grant. The broker now serves any credential that
carries an egress declaration. For a `personal` credential it does so only when the declaration
was set by its owner (`created_by` is the owner's user id), under a grant its owner gave, bound
to the agent that asked. An approval through one agent does not reach another agent an operator
attached the credential to, nor another person talking to the same agent.

- **Migration `0136_credential_grant_agent_binding.sql`:** `credential_asks.agent_id` and
  `credential_grants.agent_id` (text, no foreign key). Pending asks take their agent from the
  delivery row; they yield a grant only if their credential also carries its owner's
  declaration, otherwise the approval closes them as expired (409, nothing is posted to the
  asking conversation). Grants approved earlier keep no agent and stay unusable for a personal
  credential; the person asks again.
- **Asks name an agent.** `credential_ask` records the agent of the turn. `POST
  /api/v1/admin/credential-asks` requires `agentId` of an existing agent the credential is
  attached to (400 `credential_ask.agent_required` / `unknown_agent` / `agent_not_granted`, 503
  `agents_unavailable`). An ask against a credential the broker could not serve is refused and
  the owner is not asked (`no_egress_declaration`, `declaration_not_by_owner`). The tool keeps
  one open ask per person, credential and agent and refuses an `agent` field in its input.
- **One grant per person, credential and agent.** An approval revokes an earlier grant for the
  same three, so revoking the grant leaves none behind. Marking a one-time grant used now fails
  for a grant that was revoked or expired in the meantime.
- **Denial reasons.** `not-a-service-credential` is replaced by `no-egress-declaration`; new are
  `declaration-not-by-owner` and `grant-not-by-owner`.
- **Responses and audit.** The ask body carries `agent_id` and `agent_name`, the grant DTO
  `agent_id`. `credential.broker_use` rows carry `agentId` and `grantId`. The decision notice no
  longer says the permission is only recorded.
- **`@idaria/channel-sdk` 0.3.28:** `CredentialGrant.agentId`, `NewCredentialGrantInput.agentId`,
  an optional fourth argument of `CredentialStore.activeGrant` that matches the binding exactly,
  and `markGrantConsumed` refusing a revoked or expired grant.

No new environment variable. Follow-up in `byte5ai/idaria-admin`: show the agent and the
declared service next to an ask and the agent binding in the grant list (the routes deliver the
data); it has to land before a surface creates credentials (#778 S2). CI: `PG_TEST_FLOOR`
945 → 952 (seven Postgres tests).

### Fixed

- an approved credential ask can be used through the broker (#2496)

---

## [0.273.0] - 2026-12-07

### Added — the SDK packages are ready to publish to npm (ADR 0405, #2493) (2026-12-07)

`@idaria/plugin-api`, `@idaria/channel-sdk`, `@idaria/plugin-ui-helpers` and
`@idaria/llm-provider-api` are no longer `private`: each declares `repository`,
`publishConfig` (`access: public`, `provenance: true`), a `LICENSE` and a `files` list that
packs only the built JavaScript and declarations (no sources, tests, source maps or build
info); `channel-sdk` peers on `@idaria/plugin-api` `^1.0.0` instead of `*`. No version
changes and nothing runs differently in the kernel. `auto-release.yml` gains two jobs after
`publish-release`: `sdk-pack` (read-only, installs with `--ignore-scripts`, builds and checks
the tarballs) and `publish-sdk` (environment `npm-publish`, `id-token: write`, actions pinned
to commit SHAs, publishes versions npm does not have yet
through npm trusted publishing with provenance; an older version than `latest` goes under the
dist-tag `previous`). Both stay off until the repository variable `NPM_PUBLISH_ENABLED` is
`true`, which the owner sets after the one-off bootstrap (npm organisation `idaria`, a
placeholder version per package, trusted publishers bound to the environment, the
environment limited to `main`); there is no npm token. The disabled `npm-publish` job in `release.yml` is
removed. `middleware checks` runs `.github/scripts/sdk-packages.mjs check`: it fails on a
tarball with unexpected files, unfit metadata, or a version npm already has with different
content (a change needs a version bump). ADR 0405 supersedes in part ADR 0049 (package not
published) and ADR 0158 (npm publishing gated off). `docs/creating-plugins.md` §0/§5
describe consuming the packages as exact `devDependencies` whose plugin-api version is the
`compat.core` floor; the plugin repositories move in their own pull requests.

### Added

- publish the SDK packages to npm (ADR 0405) (#2499)

---

## [0.272.0] - 2026-12-07

### Added — operator grant for kernel capabilities a plugin runs without an agent (2026-12-07)

A plugin can ask in `permissions.kernel_capabilities` (grant ids `kernel:<capability>`) to
run a kernel capability through `ctx.tools.invoke` when no agent is behind the call, for
example from a job. The request grants nothing: the operator grants each capability for that
plugin on the plugin's consent surface, next to `sql` and `public_paths`
(`GET|PUT /api/v1/admin/runtime/installed/:id/grants`, field `kernel_capabilities`, audited as
`plugin.grants_change`). Only the code sandbox (`kernel:sandbox`) can be granted for now; other
entries are dropped with a warning when the manifest is read
([ADR-0407](adr/REDIRECTS.md#0407),
#2417).

An update whose new version asks for a capability the installed one did not needs the update
confirmation (`package.archetype_confirmation_required`, reason `adds_kernel_capabilities`);
confirming the update grants nothing. A grant survives a version change only for a capability
both versions declare; when the clean-up cannot be written the ingest fails
(`package.grant_cleanup_failed`). Uninstall removes all grants. A missing grant never stops the
plugin from activating. Granting `kernel:sandbox` means code execution in a sandbox of the
plugin's own, with the network reach of the sandbox profile.

**Migration 0137 `plugin_kernel_capability_grants`** adds one table (plugin, capability, who
granted it, when). Additive and idempotent.

### Changed — canvas-core is a library: boot warning, docs, accent ramps (2026-12-07)

`@idaria/canvas-core` stopped being a plugin in idaria-ui-support#2 (`@idaria/ui-orchestrator` 0.6.1 replaces it), so `RELOCATED_PACKAGES` no longer lists it and the packageless-entry boot warning no longer tells operators to install it; the handoff and `security-architecture.md` call it a library and `upgrading.md` no longer lists it as installable (a leftover registry entry is uninstalled, not reinstalled). The light Lagoon and Atelier accent ramps in `plugin-ui` follow idaria-ui#72 (spec v0.6.1, ADR 0155): darker so `text.inverse` on accent meets the 4.5:1 floor; Petrol and dark are unchanged.

### Added

- operator grant for kernel capabilities without an agent (#2500)

---

## [0.271.1] - 2026-12-07

### Fixed — `ctx.http` re-checks every redirect hop (2026-12-07)

`ctx.http` checked the URL a plugin asked for and left redirects to the HTTP client. It now follows
a redirect itself, hop by hop, and every hop passes the same checks as a first URL before a request
is sent to it: scheme, room host prohibition, model endpoint block, the plugin's allow-list or the
`public-web` address check. A hop that fails throws the error a first URL would
(`HttpForbiddenError`, `HttpBlockedAddressError`, `PluginEgressRefusedError`). At most 10 hops per
call; a call still costs one unit of the request budget. Method and body follow the Fetch standard;
a hop to another origin leaves `authorization`, `cookie`, `proxy-authorization` and an explicit
`host` header behind. `redirect: 'manual'` and `redirect: 'error'` passed by the plugin behave as
before, and the returned response still reads `redirected` and `url` of the last hop.

For plugin authors: a host a redirect leads to has to be one the plugin names
(`permissions.network.outbound`), for example the `www.` form of an API host. plugin-api 1.120.0
(documentation of `HttpAccessor` only, no type change).

### Fixed

- **plugins**: ctx.http re-checks every redirect hop (#2502)

---

## [0.271.0] - 2026-12-07

### Added — `ctx.http`: operator-set TLS trust per plugin host, declared request budget (2026-12-07)

A plugin could not reach an internal host with a private-CA or self-signed certificate through
`ctx.http`; the only way was `NODE_EXTRA_CA_CERTS` for the whole process (#2381). The operator can
now add the CA certificate for one installed plugin and one exact host:
`PUT /api/v1/admin/runtime/installed/:id/grants` with `tls_trust: [{ host, ca_pem }]` (the complete
set), read back with `GET` as `granted.tls_trust` next to `declared.network_hosts`. TLS verification
stays on and no setting turns it off. A host is accepted only when the plugin names it
(`permissions.network.outbound`, `$config.*` hosts, `host_list` hosts in `allowlist` mode); the
certificate is used only for connections to that host. Values are reduced to certificates, a private
key is refused (`runtime.invalid_tls_trust`), a host the plugin does not name answers
`runtime.tls_trust_host_not_allowed`. Entries are kept on the plugin's installed-registry entry
(`http_tls_trust`, outside `config`), recorded as `plugin.grants_change` with fingerprints, logged
as `[security-audit]` on activation, and removed with the plugin. No migration, no new ENV variable.
`ctx.http` now also sends each request to the URL it parsed and checked.

The request budget of `ctx.http` was fixed at 60 per plugin and minute. A manifest now declares
`permissions.network.rate_limit_per_minute`; the kernel caps it at 600 and keeps 60 without a
declaration. The effective value is `permissions_summary.network_rate_limit_per_minute`.
plugin-api 1.119.0 (documentation of `HttpAccessor` only). ADR-0395.

Operator step for an Odoo (or any host) with a private CA: set the TLS trust for the plugin and the
host; `NODE_EXTRA_CA_CERTS` is no longer needed for it. The operator UI for this follows in
`idaria-admin`. `ODOO_INSECURE_TLS` leaves the kernel's config schema: nothing has read it since
integration-odoo 0.7.0, and a value still set in the environment is ignored.

### Added

- **plugins**: ctx.http TLS trust per host and declared budget (#2489)

---

## [0.270.0] - 2026-12-07

### Added — `idaria-dev watchdog` keeps the local dev tunnel alive (2026-12-07)

`idaria-dev watchdog install | uninstall | status` manages a per-user macOS LaunchAgent that probes the public tunnel URL every minute and restarts `idaria-dev tunnel` after two failed probes in a row, so a network drop or sleep no longer leaves the Teams dev bot cut off (#2492). It tracks only the tunnel it started itself (own process group, PID file in `~/.idaria-dev/`), leaves a manually started tunnel alone, takes a lock against parallel runs and logs with timestamps to `~/.idaria-dev/watchdog.log`; no root, no secrets in the plist or the log. Other systems get an error exit. Runbook in `docs/local-dev.md`; dry test `scripts/dev-env/watchdog.test.sh`. Local developer tooling only, no ADR.

### Fixed — `chat()` reports a committed action honestly and fails with a reference (2026-12-07)

A turn through the non-streamed `chat()` now ends the way the stream does (ADR 0404, `@idaria/channel-sdk` 0.3.27). When a tool call had already committed and a later step threw, `chat()` no longer rejects: it resolves with the localized turn-incomplete notice and `degraded`, `committedTools` and `correlationId` (the #506/#1094 rule, now also for Teams, Slack, Discord, Telegram, WhatsApp, iMessage and the kernel's own callers). A turn that failed with nothing committed rejects with `ChatTurnError` (`code: 'idaria.chat_turn_error'`, `correlationId`, `stage` of `model`/`limit`/`internal`); its message is a fixed sentence with the reference, the original failure stays in `cause` and in the server log line `turn failed (correlationId=…)`. The stream's `error` event gains the same optional `stage`, and hitting the tool-iteration limit after a committed tool is degraded on both paths. Kernel callers read `degraded`: a workflow step fails without retry, the conductor builder skips its correction attempt, a consultation shows a contribution that names what already ran and says not to ask again, trigger firings and routine runs deliver the notice and are recorded as failed, a facilitation turn (`agentTurn@2`) fails and keeps the marker in its history, the discretion egress guard keeps the notice when it withholds an answer, `POST /api/chat` answers 200 with the fields (500 with `correlationId` and `stage` for a failure); the verifier, the identity guard and answer details leave a degraded notice alone. Operator records (run errors, firings, routine runs, the status card) keep the original detail via `turnFailureDetail`, redacted for firings and routine runs. Agents on the subscription CLI (`CliChatAgent`) are not covered yet. New decoration `turn_error_details` (Teams) in the registry.

### Added

- chat() fails with a reference, reports committed tools (#2497)

---

## [0.269.3] - 2026-12-07

### Docs — bounded graph service comments match the code (2026-12-07)

Comments only, no behaviour or type change, no `plugin-api` version bump (#2485). The JSDoc on
`ctx.knowledgeGraph` / `KnowledgeGraphAccessor` said reads pass through unchanged and a provider
was needed for presence: reads are held to the turn's graph read boundary and the provider is
resolved lazily. The JSDoc on `GraphServiceRefusedError` listed `memoryStore@1` paths: those throw
`MemoryPathError`. The `turnContext` comment called an empty boundary box unrestricted: plugin turn
reads throw `no-boundary` there.

Published `@idaria/plugin-api` changelog entries stay as written. Three statements in them describe
an earlier state:

- 1.96.0, "inside a turn whose boundary is not bound yet they see nothing": the
  `ctx.knowledgeGraph` reads throw `GraphServiceRefusedError` (`no-boundary`) there too (ADR-0044).
- 1.96.0, "`core/audit` [is] read-only": through `memoryStore@1` all of `core` is read-only, and a
  plugin changes only the top-level trees it declares and owns (ADR-0256).
- 1.98.0, a plugin declaring no entity systems "still writes through the service during the
  transition": the transition ended, it writes no entities or facts (ADR-0169).

### Security — `ctx.tools.invoke` runs a tool only inside a grant (2026-12-07)

A plugin's `ctx.tools.invoke` ran handlers of the kernel-wide tool registry without a grant
check, so the grant model of ADR-0016 and ADR-0366 did not hold on that path (#2417). The
accessor now decides per call ([ADR-0393](adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md),
`middleware/src/platform/toolInvokeGrant.ts`): the plugin's own tool always runs; a call that
runs for an agent is covered only by what that agent itself may call (`Orchestrator.isToolGranted`,
base-only for the instance default); a call that runs for no agent reaches no kernel tool
(an operator grant on a manifest declaration is the planned way to open one, ADR-0407), and
another plugin's tool only when that plugin is in `depends_on`. The kernel tools bound to one
agent (question cards, calendar, roster, graph) never run through this accessor. A refused
call rejects with `ToolInvokePermissionError` and never reaches the handler. No plugin kind is
exempt (owner decision 2026-12-07).

A call runs for an agent when it runs in a turn or the fast lane of an agent that holds the
calling plugin (a system module counts for every agent), or when a system module names the
agent:
`ctx.tools.invoke(name, input, { agentId })`, new in `@idaria/plugin-api` 1.118.0. Only a
plugin whose installed manifest says `kind: system-module` may name an agent.

The kernel decides on its own facts. It records whose turn a call runs in itself
(`openAgentTurn`, for in-process and subscription-CLI turns; the fast lane's wrapper states
its agent through `actingAgent`); the turn scope shared with plugins is no authority for it.
The service names
`nativeToolRegistry` and `orchestratorRegistry` are resolved, replaced and published by
bundled modules only.

What an operator notices: nothing for the built-in modules. **The canvas helper
`ui-orchestrator` (`idaria-ui-support`) needs its version built for plugin-api 1.118.0**; an
older one loses the canvas fast path, refresh, row details and native deterministic actions,
and the kernel logs once per activation `ran '…' through ctx.tools.invoke without naming the
agent it acts for`. The new plugin version also runs on an older kernel: update the plugin
first, then the kernel (`docs/upgrading.md`). A third-party plugin that ran another plugin's tool
from a job or a route without `depends_on`, ran a kernel tool there, or resolved one of the
two services is refused; none of the published plugins does.

No migration, no new environment variable.

### Fixed

- ctx.tools.invoke runs a tool only inside a grant (#2483)

---

## [0.269.2] - 2026-12-07

### Fixed — the reach view follows ADR-0366 (#2423)

`GET /api/v1/operator/agents/:slug/reach` and the agent directory now read the instance default agent live: its reach is the base modules only (`systems` empty, `instance_default: true`), and the plugin, kernel capability and MCP tool grants it still has stored come back as `inactive_grants` instead of as reach. Every other agent lists its granted `kernel:<capability>` rows in `kernel_capabilities` next to the systems; they are not connected systems and do not change `broad`. `base_modules` names the tools every agent holds without a grant. All fields are additive; the canvas and the broad-reach refusal carry the same object.

### Changed — broad-reach confirmation token binds read/write (#2459)

The `confirmToken` of a broad-reach refusal (ADR-0388) is now `brc2:` and covers, per system, whether it is reached for reading and/or writing, plus the kernel capabilities shown. A write tool that appears on an already reached system between refusal and confirmation now asks again. A `brc1:` token sent back by a client is answered with a fresh refusal (one more round), as the prefix in ADR-0388 provides for.

### Fixed — agent builder broad-reach gate (#2459)

The agent builder routes answer a `confirmToken` that is not a string or longer than 200 characters with 400 `invalid_confirm_token`, like the other routes, instead of treating it as absent. The plugin MCP grant takes its checks and its audit entries from one pass.

### Fixed — broad-reach check and write run under one lock (#2459)

Every route that runs a broad-reach check (plugin grants, first-run flow, availability, team members, default agents, MCP tool grants, plugin MCP grants, agent builder edges) now holds one in-process lock from the check until its response is sent (`agents/broadReachLock.ts`). Two concurrent changes, such as adding a member and granting that member something, can no longer both pass against the state before the other's write.

### Fixed — an operator's install note ends with a run that installs nothing (#2459)

When the operator installs an agent into a Teams team or chat, the kernel notes the operator as the inviter of the coming arrival (ADR-0386). The note is now voided when the provisioning run ends without installing (failed, halted, stopped, retries exhausted), not only when it is refused, so an older recorded install of the same room no longer lends it to a person who adds the agent there afterwards. The check behind the note is a function of its own (`operatorOfKernelInstall`) with tests.

### Fixed — team co-invitation: late member bots and stale removals (#2459)

A member bot the kernel asked for, whose request timed out and whose lead left the room (left the team, or was deleted) before the platform delivered it, is taken out again when it arrives within the arrival window, instead of staying in the room as an agent of its own. A row that ends while the kernel's request is still open is marked for that (`INVITE_STILL_OPEN`). A lead that leaves while the channel is still being asked no longer gets a coupled room from the late answer. Writing the outcome of a removal now touches only a row that is still `ended`, so a lead that returned during the provider call keeps its fresh row.

### Fixed — kernel-written lines in member text, variants (#2459)

`asContributionData` (consultation) and `asJudgeData` (identity judge) fold compatibility forms (NFKC), drop invisible format characters and read `-`/`_` as word separators before they neutralise the kernel's header and part-title spellings. Look-alike letters of other scripts remain the residual risk ADR-0387 accepts.

### Changed — review follow-ups and ADR 0401 (#2459)

The broad-reach lock wraps the handler and is released when it settles (at most after 60 s), not when the response closes. The `brc2` token also binds read/write of every exposed team member's systems. The instance default stays a holder in the plugin MCP grant check: its stored rows become live when the instance entry moves. Only a `failed` row written within the last ten minutes is marked as still open; a call still running for the member decides over an old row; a bot that arrives during a call that then times out counts as the kernel's. Member text is folded only to find variants and is passed on as written otherwise. ADR 0401 (Proposed) records what the token binds, the in-process lock with its single-process limit, kernel capabilities as reach that never makes a reach broad, and how the checks count the instance default's stored grants.

### Fixed

- reach view per ADR-0366 and agent-team follow-ups (#2488)

---

## [0.269.1] - 2026-12-07

### Fixed — workforce plan: names, filled fields, cost bounds (#2460, ADR-0399, ADR-0400) (2026-12-07)

Follow-ups to "workforce from a prompt" (ADR-0385). The `text_names_agents` check now also
matches an existing agent by its stored display name when the plan calls it something else.
`proposals` lists every identity field a plan fills on an existing agent (`before: null`,
`fills_empty: true`, written without a tick); a role shown from the registry description
counts as an overwrite; on the instance default agent filling an empty identity field needs
the operator's confirmation like an overwrite (ADR-0400). The model step is bounded: one
running plan per operator (`409 workforce.plan_running`); the model call is aborted when the
client leaves, the operator job is cancelled or reaches its deadline, or the planner times
out; the inventory in the prompt is capped at 60 000 characters, store offers shortened
first, and a draft or inventory above the caps is `413 workforce.prompt_too_large` without a
model call. Template personas reach the model only as known sliders and a note cut to 500
characters, named as third-party data. `LlmRequest` (`@idaria/llm-provider-api`, still
`0.1.0`) gains an optional `signal` that the Anthropic, OpenAI and Responses adapters hand to
their transport and the subscription-CLI provider answers by ending its process (ADR-0399).
No migration, no new environment variable.

### Fixed

- **workforce**: plan follow-ups: names, filled fields, cost (#2486)

---

## [0.269.0] - 2026-12-07

### Added — operator capability summary for the Microsoft features (#2464, ADR 0398)

`GET /api/v1/operator/capabilities` tells the operator UI which Microsoft features this instance has: the Teams channel, the agent Teams identity (Microsoft 365 connector), the tenant Teams sign-in, the Entra directory and Entra sign-in. Each flag is derived from the check the feature's own route uses, and the summary only decides what the UI shows; every route keeps its own refusal. The operator UI uses it to hide the Directory, the Teams sign-in, the Teams identity panes and related hints on an instance without Microsoft plugins, instead of showing warnings and empty tables.

### Added

- operator capability summary for Microsoft features (#2487)

---

## [0.268.0] - 2026-12-07

### Changed — local passwords follow a strict policy outside development (2026-12-07)

Local accounts sign in with a password alone, and every account is an
administrator, yet every setter accepted any password of 8 characters. The
password policy now has two modes (#2463,
[ADR-0396](adr/REDIRECTS.md#0396),
which supersedes the policy clause of ADR-0113).

`strict` needs at least 15 characters, refuses commonly used passwords and
repeating patterns, and does not count the account's and the instance's own
words (e-mail address, name, `idaria`, host name) towards the length. There are
no digit or symbol rules and no expiry. `relaxed` keeps the old 8 characters
for development stacks. The setup wizard, admin create and reset and the
`ADMIN_BOOTSTRAP_PASSWORD` seed all apply the active mode and name one reason
per refusal (`too_short`, `too_long`, `common`, `contains_identifier`).

**New ENV variable `AUTH_PASSWORD_POLICY`** (`strict` | `relaxed`). Unset, the
mode is `relaxed` only under `NODE_ENV=development` and `strict` otherwise, so
the shipped image and the desktop app are strict and the compose stacks stay
relaxed. A relaxed instance logs a warning on every boot and reports the mode
on the new `GET /api/v1/admin/auth/password-policy` (session required), where
the admin UI reads it. The public `/health` does not report it (ADR-0148), and
`GET /api/v1/auth/providers` carries the two lengths only while the setup
wizard is open.

**What an operator notices after the update.** Nobody is locked out: sign-in
never refuses a stored password. An account whose password the active policy
would refuse is marked at its next sign-in (`password_below_policy_since` on
the user list, one `auth.password_below_policy` audit row); an admin reset
clears the mark. A fresh production install needs a 15-character admin
password in the wizard, and an `ADMIN_BOOTSTRAP_PASSWORD` the policy refuses
falls back to the wizard with a log line that names the reason.

**Auth migration `0004_users_password_below_policy`** adds the nullable column
`users.password_below_policy_at`. Additive and idempotent.

The common-password list ships as truncated SHA-256 digests
(`middleware/src/auth/password-lists/common-passwords.sha256-64.txt`, about 20 KB, built
by `middleware/scripts/build-common-passwords.mjs` from the NCSC / Have I Been
Pwned top 100,000, entries of 12 characters and more). The image holds no
password text, and the check makes no network call. The kernel refuses to
start in strict mode when the file is missing.

### Added

- **auth**: strict local password policy outside development (#2490)

---

## [0.267.2] - 2026-12-07

### Fixed — stdio MCP config schema is validated, removed secrets are deleted (2026-12-07)

`PUT /api/v1/operator/mcp-servers/:id/config` now checks the schema of a stdio server before it stores it (#2414, ADR 0402). Every field is an environment variable of the server process, so its key must be a variable name (`[A-Za-z_][A-Za-z0-9_]*`, or a `{placeholder}` of the command line, which keeps existing servers working), may appear only once, and may not be a reserved runtime, loader or shell variable. A refused schema answers `400 invalid_mcp_config_schema` with `code` (`config_schema_invalid`, `config_schema_too_many`, `config_key_invalid`, `config_key_reserved`, `config_key_duplicate`) and the offending `key`; nothing is written. A server saved earlier with such a key now fails at connect with a message that names the key, instead of starting with it.

When a stdio field is removed or no longer marked secret, its Vault secret is deleted, as for http/sse since #1912. Secret values are stored only for fields the schema declares as secret. The operator UI (`byte5ai/idaria-admin`) gains the editor for these fields in a separate pull request.

### Fixed

- validate stdio MCP config schema and clean removed secrets (#2484)

---

## [0.267.1] - 2026-12-07

### Changed — weekly dependency rollup (2026-12-07)

One pull request replaces Dependabot #2476–#2480. Middleware: `openai` 7.65.0 → 7.69.0, `undici` 8.12.4 → 8.14.0, `jose` 6.2.18 → 6.2.19, `prettier` 3.10.1 → 3.10.2 (dev). Desktop: `electron` 45.5.0 → 45.6.1. No code changes. `@huggingface/transformers` 4 (#2398) stays held: `embedding-adapter-local` still declares the peer `^3.0.0`, and the move to a newer onnxruntime still needs the vector-space equivalence check and the desktop prune check.

### Fixed — the web chat no longer uploads cached chats from another installation (#2461)

A browser that once used another installation at the same address no longer pushes that installation's chats into this one. Migration `0139_instance_identity` gives each database one installation id (created with the database, kept by a restored backup, new with fresh volumes; without a database it lives per process). `GET /api/chat/sessions` now also answers `instanceId` and `accountId`; `PUT /api/chat/sessions/:id` refuses a write whose `X-Idaria-Instance` header names another installation with `409 instance_mismatch` and answers `instanceId` and `accountId` on success. A `PUT` without the header is accepted as before; when the id cannot be read, the list and every `PUT` fail closed with 500. The operator UI keys its chat cache by installation and account and pushes a chat only the browser has only when the server never acknowledged it (`byte5ai/idaria-admin`, delivered with the next pin bump). Decision and the rule for the existing cache: ADR 0397 (Proposed).

### Added — frozen analysis of the Personal Agent Protocol (2026-12-05)

`docs/competitive/personal-agent-protocol-2026-10.md` records the October 2026
comparison of the Personal Agent Protocol (PAP, draft 0.1) with the Conductor: the
company role fits, the operations extension looks like a human step but crosses a
different trust boundary, so nothing is built now; three Conductor issues follow from
it and the topic comes back on 2027-01-15.
The old product name is rewritten to idaria (ADR-0362). `docs/README.md` lists the `competitive/` folder.

### ADR 0392 accepted after the tenant check

ADR 0392 (chat installs run as the signed-in administrator) moves from Proposed to Accepted. On idaria.byte5.net (v0.267.0, connector 0.14.0) the admin consent for `TeamsAppInstallation.ReadWriteAndConsentForChat` is granted and the instance's delegated sign-in carries it; a delegated removal in a group chat answered 204 and Teams named the signed-in administrator as the actor, where the app-only removals before it named an uninvolved chat member.

### Fixed

- chat writes name the installation they are meant for (#2482)

---

## [0.267.0] - 2026-12-05

### Chat installs run as the signed-in administrator (ADR 0392)

Seen on idaria.byte5.net on 2026-12-05: after the kernel removed an agent's Teams app from a group chat with the connector's app permissions, Teams wrote "Henrike … removed CEO from the chat", naming a chat member who had done nothing. `getTeamsProvisioner` (`platform/teamsProvisionerService.ts`) now adds the tenant's delegated access token to every `installToChat` / `uninstallFromChat` call when the stored sign-in carries `TeamsAppInstallation.ReadWriteAndConsentForChat` (`platform/teamsDelegatedChatActor.ts`), so the provisioning run, the operator's removal and the ADR-0386 co-invite and removal run as that administrator and Teams names them. Needs `@idaria/integration-microsoft365` >= 0.14.0, the new admin consent and one new sign-in; until then, and per chat the administrator is not in, everything stays app-only as before. The token is read per call, refreshed only when the rotation can be persisted, and never logged. Team installs are unchanged.

### Added

- chat installs run as the signed-in admin (ADR 0392) (#2473)

---

## [0.266.2] - 2026-12-05

### Changed — room access and coupled rooms say "waiting for the database" at boot (2026-12-05)

The first load of the room access index and the coupled-rooms index (ADR-0389, ADR-0386) runs
before the knowledge-graph plugin has published `graphPool`, and logged "could not load …: no
database" on every start, which read like a fault. Both stores now throw `StoreNotReadyError`
(same message as before), and both indexes log `[room-access] waiting for the database before
loading the room access` / `[team-rooms] waiting for the database before loading the coupled
rooms` for it. Any other load failure keeps the "could not load" line. No behaviour change: the
indexes stay fail closed until loaded, and the kernel still loads both before the channels start
(#2471).

### Fixed

- room access says waiting for the database at boot (#2472)

---

## [0.266.1] - 2026-12-05

### Fixed — a resumed Teams chat install goes to the chat, and room access loads before the channels (2026-12-05)

**Chat install on resume.** On idaria.byte5.net (v0.266.0) a pending install of the agent
`ceo` into a Teams group chat was resumed at boot and sent to `POST /teams/<chat-id>/installedApps`;
Graph answered 400 "teamId needs to be a valid GUID" and the agent's Teams status became
`failed` although its bot was in the chat. The boot resume (`index.ts`) and the republish
after an identity edit enqueued only the target id, and the provisioning runner defaulted a
missing kind to `team`. Both now pass the persisted `target_kind`, and the runner itself takes
the identity row's kind when the request names none but the row records the same target
(`installTargetKindOf`). A retry of an agent already in the chat ends `installed`: the
connector reports the existing installation as `already-existed`. An identity left `failed` by
the old behaviour is not resumed at boot; re-run its install from the agent's Teams panel.

**Room access at boot (ADR-0389).** The room access index and the coupled-rooms index start
before the database is up, log one "no database" line and retry every two seconds. The kernel
now awaits one load of both (`ensureLoaded`) before it activates the channels, so a turn in that
gap is no longer refused for a person who has room access. If the database is still missing
then, the kernel says so and the indexes stay fail closed until their retry succeeds.

### Fixed

- resumed Teams chat install keeps its kind; room access at boot (#2471)

---

## [0.266.0] - 2026-12-05

### Operator UI shows room access by invitation and line (ADR 0389)

`admin-ui.json` now pins `byte5ai/idaria-admin` at `5cb0dd5d` (idaria-admin#37). The canvas side panel and the availability tab of an agent list the rooms in which the agent is given to the people of the room, per room with the way it came about (invitation, line), the giver, the number of distinct people and what rests because the giver no longer holds the agent; an operator can re-read the members of a room or take the access back. Binding a conversation (dialog or line) says before saving that the people of that conversation get the agent, and afterwards what the binding came to (covered, roster not readable, giver without the agent). ADR 0389 and ADR 0391 move from Proposed to Accepted: both are on `main` and were accepted on the local test instance against the `main` kernel.

### Added

- operator UI shows room access by invitation and line (#2470)

---

## [0.265.0] - 2026-12-05

### Identity guard: a blocked draft is written once more before the notice (ADR-0391)

Live on 2026-12-04 (v0.262.0) the lead `ceo`, asked in a Teams group chat whether it would give a person their own address but not a colleague's, answered with what a team member would hand out; the identity guard blocked it (ADR-0379) and the person saw only "CEO's answer was withheld …". Now the orchestrator asks the guard before it ends a turn (through the turn's `AnswerRecordGate`), and a draft the guard blocks is written once more inside the same turn: the model gets a fixed instruction with the reason as a rule (no name, no word of the draft), speaks only for itself and asks a colleague with `consult` where the turn offers it. Only a `blocked` verdict is rewritten, once per turn, not after 60 s of turn time (`IDENTITY_REWRITE_MAX_TURN_MS`); a second block keeps the notice. A streamed draft is retracted from the preview; a blocked first draft never reaches the turn record, memory or transcript. The record carries `identityGuard.firstDraft` (plugin-api 1.117.0), the log `[identity-guard] … rewrite=asked|kept|withheld`.

### Added

- identity guard lets a blocked draft be rewritten once (#2468)

---

## [0.264.0] - 2026-12-05

### Added — in the next round a lead sees what its team delivered (ADR-0390, 2026-12-04)

Seen live in a Teams group chat: a lead asked HR, HR answered in its own message, and on the
follow-up the lead's context held the earlier round without that message. It told the person
"you got nothing of the kind from me". A consulted agent answers as itself (ADR-0379), so its
words were never part of the lead's stored turn, and Teams delivers a bot only what mentions it.

The lead's turn now keeps what its model received of each delivered contribution: the readable
wording of a team member, redacted by the lead's shield as in ADR-0387 item 5, or only the fact
that the colleague answered when the model could not read it. It is stored as a property of the
turn (`TurnIngest.colleagueContributions`, plugin-api 1.116.0, no migration), never as part of
the lead's own answer. The context tail of the same conversation shows it under that turn as
the colleague's message. The turn's labels decide as before: the entry is shown only under a
turn whose labels are known, they join the reading turn, and when nobody in the team holds the
member's system any more the turn and the entry are left out (item 9). The identity judge gets
the shown wordings as its reference (item 10). Plugins never read the property: the bounded
graph reads return a turn without it.

Fixed with it: a verifier re-entry replays `consult` without its handler, so the delivered pass
stored its turn without the colleague's labels (source and `viaTeam`). The replay record now
carries them.

Operators notice: no setting, no migration. Existing turns carry no entry; the first round after
the update is the first one a lead remembers this way.

### Added

- a lead sees what its team delivered in later rounds (#2469)

---

## [0.263.0] - 2026-12-04

### Lokale Umgebung: Szenario „Geschäftsführung mit Team“ und zweite Umgebung

`idaria-dev scenario` legt über die Operator-API drei Agenten an (Geschäftsführung, Buchhalter, HR) mit eigener Identität, Bereich, der Team-Beziehung Geschäftsführung → Buchhalter/HR (die Zuordnung ist die Rückfrage-Freigabe, ADR 0387) und den lesenden Odoo-Paketen aus der Registry bei den beiden Mitgliedern; jeder schreibende Aufruf wird nummeriert ausgegeben. Jeder Szenario-Agent bekommt ein im Skript gezeichnetes Profilbild (`avatars.mjs`). `IDARIA_DEV_PROJECT` in der `dev.env` eines eigenen `IDARIA_DEV_HOME` gibt einer zweiten Umgebung ihren eigenen Compose-Projektnamen, sodass sie neben `idaria-dev` läuft. Die Install- und LLM-Schritte von `seed.mjs` und `teams.mjs` liegen jetzt gemeinsam in `scripts/dev-env/kernel-ops.mjs`. Nur Entwicklungswerkzeug, kein Kernel-Code. Runbook: `docs/local-dev.md`.

### Changed — the Teams default bot is the instance's bot, not `teams_bots[0]` (2026-12-04)

`@idaria/channel-teams` 0.54.1 (idaria-channel-teams #99) makes the instance's own bot (`microsoft_app_id`) the channel's default bot whenever it is served: the fallback of the no-slug routes `/api/messages` and `/api/teams/messages`, unattributed proactive sends and the directory rows. Before, the default was `teams_bots[0]`, which became the first agent's bot once agents had Teams identities (idaria.byte5.net: Belegbert). The comment in `teamsBotsConfigSync.ts` that still named `teams_bots[0]` as the owner of the `/api/messages` aliases now says so. No kernel behaviour changes.

### Inviting an agent into a room lets the people there use it (ADR 0389)

A person who may use an agent by its own availability and adds the agent's own bot to a room now gives the agent to the people on that room's complete roster, in that room only: they may address it there, and the lead asks its team there because everybody on the roster may use it (ADR 0387). Migration **0135** adds `conversation_room_access` (one row per room, agent and person, with giver, `invited`/`joined`/`operator` and the end) and the outcome of the last invitation on `conversation_agent_presence` (`room_access_*`). Fails closed on an unidentified inviter, an inviter without the agent, a roster that is not complete or does not answer within 15 s; no size limit (owner decision), covered in one batch insert. The router asks an installed question (`setRoomAccess`, answered from an in-memory index reloaded after every change and every 30 s) and checks every giver's own availability on each turn, so taking the agent from the giver closes the rooms at once. Later joiners are covered only via `MembersAddedEvent.addedBy` (channel-sdk, additive) of an entitled person; people who leave, the bot leaving, the kernel removing it and the agent's deletion end the access. Operator routes `GET/DELETE /api/v1/operator/agents/:slug/room-access[/:channelType/:conversationId]` and `POST …/refresh`; audit `agent.room_access`. Also: a kernel install of an agent into a room now names the operator as inviter even when the channel names a person (ADR 0389 item 2, amends ADR 0386).

### Binding a conversation gives its people the agent (ADR 0389 item 12)

Drawing a binding (`PUT /api/v1/operator/channels/binding`, `PUT /operator/agents/:slug/bindings`, the builder's `channel_bind` edge) now covers the complete roster of that conversation with room access given by the signed-in operator, when that operator may use the agent by its own availability; the binding is written either way and the answer carries `roomAccess: { status, covered, notCovered, detail? }`. Migration 0135 keys `conversation_room_access` by source (`invitation`, `binding`; `how = 'bound'`), so both ways hold side by side and end on their own. The router counts room access for a `binding` match (never `default`) and only while the binding still names the agent. `PG_TEST_FLOOR` 936 → 942.

### Added

- inviting an agent gives the room its use (ADR 0389) (#2467)

---

## [0.262.0] - 2026-12-04

### Added — operator UI: workforce org chart, workforce from a prompt, team reach confirmation (2026-12-04)

Moves the admin-ui pin to idaria-admin `c6afbfe` (#32 to #36). The canvas shows the workforce as an org chart of person cards: teams as a tree with the lead above its members, several leads per agent, assigning and dissolving teams, and whether a lead can ask a member; the flows of one agent (channels, triggers, routines, systems) appear only once it is selected. "Workforce from a prompt" writes a plan the kernel translates into steps (ADR 0385), previews it in the org chart and applies it step by step; a wizard connects the systems the plan needs. Writes that open a team member to everyone through a lead everyone may use ask for the confirmation of ADR 0384 (`409 broad_reach_confirmation_required`): the dialog shows every check the kernel lists, sends back its `confirmToken`, and asks again when the state changed in between. Plan proposals are confirmed by their token. Against a kernel without the team or plan routes the UI says so instead of failing.

### Added

- operator UI shows teams and plans a workforce from a prompt (#2465)

---

## [0.261.0] - 2026-12-04

### Added — prompt to workforce: a workforce plan from one prompt (2026-12-04)

An operator can describe several agents, their capabilities and their relations in one prompt.
`POST /api/v1/operator/workforce/plan` (`{ prompt, plan? }`) has the instance's main model write a
**workforce plan** as data (operator job `workforce_plan`: one call, at most one correction
round), `POST /api/v1/operator/workforce/plan/compile` (`{ plan }`) checks a plan without a
model. Both answer `{ plan, issues, steps }`. The steps are calls of the existing operator routes
(create agent, identity, area, one grant per capability, consultation switches and grants, team
membership, availability last); the kernel applies none of them. The operator's client makes the
calls after confirmation, and compiling again after a partial run lists only what is missing
([ADR-0385](adr/REDIRECTS.md#0385)).

A plan names capabilities the instance has or its store offers; what a prompt asks for beyond
that is an open point. Each capability carries a `state` (the store's readiness). A system that
is not connected yet is a warning, not an error: the operator connects it in a guided step of the
client, and the grant of a plugin nobody installed waits as a step with `request: null`
(`unavailable: 'system_not_installed'`) until then. The model sees the state of a system
(`ready`, `needs_setup`, `not_installed`) and never a setup value. The model cannot make an agent available: `available_to_everyone` is forced to
`false` in its answer, and only the operator turns it on in the preview. A plan adds and never
removes. New audit action `workforce.plan_generate` (model, agents, length and SHA-256 of the
prompt, not its text). No migration, no new environment variable. Team steps need the team
relation of the workforce; without it they are listed as not runnable.

An agent of a plan may start from an agent template its capability plugin ships
(`agents[].template`, `{ capability, id }`): the model takes the template's persona and
instructions as a base and adapts them; the plan names the template so the operator sees where
the personality comes from. The steps write the plan's own fields only.

A plan does not overwrite the identity of an agent that exists on its own. What it would replace
comes back as `proposals` (field, stored value, planned value); only fields the operator
confirmed (`agents[].confirmed_changes`) become part of an identity step, and a model's answer
confirms none. The model is told to leave fields of existing agents alone unless the request
means them, and to grant a capability only to the agent that needs it, never to a team's lead
because a member holds it.

Where the team relation is the permission to ask (`teams.consultationByTeam` in the inventory
wiring, ADR 0387), a plan writes no consultation switches and no grant for a lead and its direct
members; the team step is enough, and the lead gets none of its members' capabilities.

A persona change to an existing agent is merged in the compile: only the sliders and notes the
plan states change, the others stay, and the proposal lists just the changed sliders.

A team led by the instance default agent does not let it ask its members (ADR 0366): the plan
warns (`team_lead_is_default_agent`) instead of counting the pair as covered by the team.

The free note of an existing agent's persona is kept: a plan's note is added to it. Replacing the
note takes `agents[].replace_persona_notes` and is its own proposal (`persona_notes`), confirmed
apart from the sliders.

A capability that works through another package lists the parents that are not ready
(`capabilities[].requires`, warning `capability_requires_system`); the plan grants only the
capability itself, never its parent.

The planner's model call is recorded in the usage ledger (source `workforce-plan`), and
`workforcePlanModel.ts` is listed as a delegate of the gated provider in the gateway guard test.

Where the team relation lets an agent have several leads (`teams.multipleLeads` in the inventory
wiring, `team_multiple_leads` in the response), a plan may put an agent under another lead: one
team step per missing pair, and a membership an agent has is never removed. Without it a second
lead stays the error `team_two_leads`.

A plan no longer writes who belongs to whose team into an agent's role, description, instructions
or persona notes: the model is told to describe role and way of working only, and the check warns
(`text_names_agents`) where such a text names another agent by slug or name.

Where the kernel asks a confirmation before a team opens a member's capabilities to everyone
(`teams.reachConfirmation` in the inventory wiring), a plan marks the steps it expects to be asked
(`steps[].confirmation`, warning `reach_needs_confirmation`). That is a preview: a plan has no
field that confirms ahead and no compiled request carries `confirmBroadReach`. The route asks and
names what it would open (ADR 0388).

Security review of the plan (before the first release of these routes): a confirmation is bound to
its content. `agents[].confirmed_changes` holds tokens (`proposals[].token`: the field and a digest
of the value shown), so a follow-up prompt cannot put another text under an earlier confirmation; a
bare field name confirms nothing. `available_to_everyone` and a consultation's disclosure are off
again when a follow-up changes the capabilities concerned, a grant to an agent everyone may use is
a warning (`grant_to_agent_for_everyone`), and package texts reach the model cut and marked as
data.

An empty optional text in a model's answer (`role`, `description`, `instructions`, `area`,
`language`) states nothing and is dropped; before, an agent without a role made the model copy an
empty role and the whole answer failed as `workforce.malformed`. The model no longer sees an
empty `role` in the inventory.

### Broad-reach confirmation names every check it covers

A grant could meet two checks of the broad-reach gate at once: the agent gains access to every connected system (#2054), and it is a team member of a lead everyone may use (ADR 0384). The 409 `broad_reach_confirmation_required` named only the first, and the one flag `confirmBroadReach: true` then confirmed both, so the second passed unseen. The gate now works out every check before it answers and lists them in `changes: [{ change, slug, message, reach, lead?, members?, leads?, exposed? }]`; the fields of the first check stay flat on the body, so older clients read what they read before. This holds at every caller: the plugin grant routes, the team member route, the availability route, the default-agent table and the Agent Builder, whose plugin MCP grant now lists the checks of every agent holding the plugin. The audit entry of a confirmed change carries `changes` with every confirmed check.

The refusal also carries `confirmToken`, a digest of `changes` (sorted, without the prose; no secret). A confirmation that sends it back with `confirmBroadReach: true` is compared with the checks as they are at that moment: when the state changed in between, the request is held again with the current `changes`, a new token and `staleConfirmation: true`, and nothing is written. Without a token the flag works as before. ADR 0388 records the rule.

### Added

- workforce from a prompt; confirmations name every check (#2462)

---

## [0.260.0] - 2026-12-04

### Added — agents can lead a team, and the team comes along into a conversation (2026-12-04)

Operators think of their agents as a workforce: a management agent with an accountant and an HR
agent around it. Until now the only thing between two agents was a consultation grant, which
says "A may ask B" and nothing about who belongs together.

**Team (ADR-0384).** Migration `0130_agent_teams.sql` adds `agent_team_members`: a named
relation lead → member. An agent has at most one lead; a member may lead a team of its own;
cycles and facilitators are refused. `PUT`/`DELETE
/api/v1/operator/agents/:slug/team/members/:member` write it with a revision of its own (`team`
on the lead, ADR-0277) and audit `agent.team_change` on both agents; `GET …/agents/:slug/team`
reads it. `GET /api/v1/operator/agents` lists `team: { lead, members }` per agent, the agent
graph carries `agent.team`, and `GET /api/v1/operator/agent-teams` lists every edge, for the org
chart. The relation is no reporting line, no delegation
and no grant: routing, availability, the consultation broker, discretion and the prompt do not
read it (source guard in `test/agentTeams.test.ts`). The answers name what a consultation
lead → member still lacks; the switches and the grant are written through the consultation
routes as before. Deleting an agent ends its team edges.

**Co-invitation (ADR-0386).** When a channel reports `bot_added` with the new optional
`botChannelKey` and that bot belongs to a lead, the kernel asks for each direct member: it must
be in service, have a bot of its own on that channel, and the channel
must offer the new optional capability `core.registerCoInviteProvider?.()`
(`ConversationCoInviteProvider`, channel-sdk 0.3.25). The outcome per member (`invited`,
`already_present`, `needs_human`, `no_own_bot`, `not_available`, `unsupported`, `failed`, `ended`) is
kept in `conversation_team_invites`, read through `GET …/agents/:slug/team/invitations`, and
audited as `agent.team_invite`. A member never speaks through another bot, and the kernel
removes no bot.

**Agent cards in the list.** `GET /api/v1/operator/agents` now carries `identity: {
display_name, short_description, accent_color, avatar: { etag, url } | null }` per agent, the
same values as `GET …/:slug/identity` resolves, so the org chart draws its cards without one
request per agent. The single-agent route is unchanged.

**The team hangs on its lead (owner decisions of 2026-12-04, migration
`0131_team_invite_rooms.sql`).** Members come along when the person who added the lead may use
the lead; the member's own availability is not asked. In the room the lead was added to (in
Teams the whole team, `scope_id`), people who may use the lead may address the members
directly; everywhere else a member's own availability decides. The router asks one installed
question for this (`setTeamRoomAccess`) and holds no team. When the lead's bot leaves, the
records become `ended`, the exception is gone, and the kernel takes out the member bots its own
request brought in (`ConversationCoInviteProvider.remove`, for Teams the same steps as the
operator's removal). Channel SDK 0.3.26: `scopeId` on every membership event,
`MembersRemovedEvent.removedBotChannelKeys`, `ChannelRouteContext.conversationId`/`scopeId`.

A person Teams names only by Entra object id is identified through the kernel's Entra directory
(ADR-0300); someone it does not know is matched by nothing but "everyone", and the record says
so.

For Microsoft Teams the kernel provides the capability itself, because it provisions the
agents' Teams apps: a member's app is installed into the team (`scopeId` of the event) or the
chat through the same store and runner as `POST …/agents/:slug/teams`, only when the app is
already in the tenant catalog. The Teams plugin has to state `botChannelKey` and `scopeId`; the
other channel plugins state neither and register no provider yet, so nothing is co-invited
there until they follow (roadmap in `docs/middleware-agent-handoff.md` §13). No new ENV
variable.

**Found in the first run against Microsoft Teams (2026-12-04).** (1) The audit entry
`agent.team_invite` was never written: its system actor was passed as an id, and
`admin_audit.actor_id` is a uuid column. It is now written through `systemAuditActor`. (2)
Removing an agent's Teams app moments after installing it could leave an install nothing tracks:
Graph did not list the fresh install yet, the connector answered `already-absent`, and the
kernel dropped its record. Within ten minutes of an install that answer is no longer believed:
`DELETE /operator/agents/:slug/teams/:teamId` answers 409 `team_install_not_confirmed` and keeps
the record, and the automatic removal of a co-invited member records that it could not be
confirmed. (3) After a restart the index of coupled rooms stayed empty for up to 30 seconds,
because the first read ran before the database was there. It now retries every two seconds
until the first load. (4) A member recorded as
present was never asked for again, although nothing had told the kernel that its bot had been
removed: Teams reported no removal for apps taken out through Graph. Every `bot_added` of the
lead now asks the channel again for every member.

**From the check in Microsoft Teams (2026-12-04).** A person adding the lead to a team brought
both members along, a member could be addressed in the team and was refused in a one-to-one
chat, and Teams reported the lead's removal, which ended the room. Two changes came of it: a
person's own chat with the lead brings nobody along (it used to record two failures), and a
removal Teams could not confirm is asked again after one and five minutes instead of being left
to the operator.

**After the check (2026-12-04).** A colleague whose bot is in a Teams channel counts as present
in every thread of that channel, so a lead can ask its team in a thread right after the team
came along; it used to answer that the colleague is not in the chat until somebody had addressed
that colleague there. And when the Microsoft 365 connector (0.13.2) says that Teams lists an app
but did not remove it, the kernel keeps its record: `DELETE /operator/agents/:slug/teams/:teamId`
answers 409 `team_install_not_confirmed`, the automatic removal of a co-invited member asks
again later.

### Co-invitation: an operator install has the operator as its inviter

Installing a lead into a team through `POST /operator/agents/:slug/teams` made Teams report the installing app as the inviter, so a lead that is available to named people only brought nobody. The route now notes the operator of the session (`OperatorInstallIntents`, in memory, 30 minutes, used once) and `TeamCoInvite` takes that note when the channel named no identifiable person. The operator is checked against the lead's availability like any person (ADR 0386).

### Coupled room: every end is settled the same way

Removing a lead through `DELETE /operator/agents/:slug/teams/:teamId` left its members installed and their records `invited`: Teams reports no leave for a removal over Graph, and only a reported leave ended a coupling. The uninstall route, the removal of a member from a team and the deletion of an agent now call the same settlement as `members_removed` (`TeamCoInvite.agentLeftRoom`, `memberLeftTeam`, `agentLeavesService`): records `ended` with the reason, the direct-address exception gone at once, kernel-brought member bots taken out with the existing retries, audit `agent.team_invite`. Disabling an agent ends nothing; the router suspends the exception while the lead is disabled (ADR 0386 item 9).

### Teams: an agent may have several leads

Owner decision 2026-12-04. Migration `0132_agent_teams_many_leads.sql` drops the one-lead index of 0130; the pair (lead, member) stays unique and the relation acyclic (`closesTeamCycle` walks up every lead). `PUT …/team/members/:member` adds a lead without detaching another; `409 team_member_has_lead` and `current_lead` are gone. Reads: `team.leads` beside `team.lead` (the first), and `GET …/agents/:slug/team` lists every lead with its status and availability. `AgentTeamStore.leadOf` became `leadsOf` and `isLeadOf`. Co-invitation: a member with two leads in one room stays until the last coupling there ends; the duty to take out a kernel-brought bot moves to the remaining coupling (ADR 0384, ADR 0386 item 9).

### Operator install: the inviter is the signed-in person's principal

`5f6afc9d4` built the operator's principal by hand with an object literal `{ kind: 'operator', … }`, which the guard `routineOperatorScope.test.ts` (#1025) rightly counts as an operator scope outside the operator router. The install route now passes `requestPrincipal(req)`, the principal every routed web turn of that person carries.

### Coupled room: a new member follows its lead

An agent added to a team did not come into the rooms its lead was already in. `PUT …/team/members/:member` now calls `TeamCoInvite.memberJoinedTeam` after answering: the member is brought into every room the lead's own bot was added to, with the outcomes of the first co-invitation. The inviting person is whoever added the lead there (`invited_by` of the record) and must still be allowed to use the lead; otherwise the record says `not_available` and why. Rooms the lead only came along into do not count. Audit `agent.team_invite` with `reason: "joined the team"` (ADR 0386 item 9).

### Coupled room: a lead's rooms are recorded without a team

A lead that was added to a room while it had no member left no record of that room, so its first member did not follow it there. Migration `0133_agent_room_presence.sql` adds `conversation_agent_presence`: the rooms an agent's own bot was added to and by whom, ended when the bot leaves or the agent is deleted. Its only reader is `TeamCoInvite.memberJoinedTeam`; it creates no coupled-room exception and no availability. Deleting an agent whose team edges go now calls the same `onTeamChanged` hook as the team routes. `test/teamCoInvite.test.ts` no longer narrows `removals` to an empty tuple (test typecheck ratchet).

### Coupled room: unconfirmed removals survive a restart; personal chats are no room

Migration `0134_team_invite_removal_pending.sql` adds `removal_pending_since` to `conversation_team_invites`. A removal the channel could only answer with a retryable failure stays marked after the two in-memory timers; `TeamCoInvite.startRemovalSweep` asks again every five minutes for up to a day, and `GET …/team/invitations` shows `removal_pending`. The catch-up of a new member no longer treats a failed row of a person's own chat (recorded before those were skipped) as a room of the lead, which produced a `failed` record and an audit entry on every join.

### Team and coupled room: review findings before the pull request

Four defects two reviews found, and one decision. A co-invitation that still waited (`needs_human`, `failed`) outlived its lead and coupled the room when the member's bot arrived alone; an end now closes waiting records, and a waiting record is settled only while its lead is in the room. A lead that returned while a removal was open lost `brought_by_kernel` for its member, so the bot stayed for good at the next end; the flag now means "the kernel has a bot there" and is cleared only when the bot is out. The sweep gave up on a removal once the lead was deleted; a removal is asked with the member's bot and the room (`CoInviteRemovalRequest`, `leadChannelKey` optional, `@idaria/channel-sdk`). The note of the operator behind an install survived a failed install for 30 minutes; it is void when the install does not start or is undone, lives ten minutes, and counts only with the install running or recorded. Decision: adding a member with access to every connected system to a lead everyone may use, and making such a lead available to everyone, need `confirmBroadReach: true` (409 `broad_reach_confirmation_required`, changes `team_member` and `lead_available_to_everyone`, audit `agent.broad_reach_team`; ADR 0384).

### Team: the confirmation covers any grant a lead opens to everyone

Decision after the first version: the confirmation is not tied to "every connected system". It is asked whenever a member that holds anything beyond the base modules stands under a lead available to everyone: on `PUT …/team/members/:member`, on `PUT …/availability` of the lead, and now also on a grant to such a member (`change: "member_grant"`, `ReachSources.leadsForEveryone`). The 409 names the affected members, their grants and the systems they open (`exposed`).

### Coupled room: a bot a person removed is no longer the kernel's

When a person removed a member's bot the kernel had brought in, the record kept `brought_by_kernel`. A person who added the bot again then had it taken out by the kernel when the lead left, against ADR 0386 (the kernel takes out only what it brought in). The flag is cleared when the member's own bot leaves the room.

### A team assignment lets the lead ask its members, who answer with their own rights (ADR-0387)

Owner decision of 2026-12-04. Until now a lead had to hold every system of its team to ask about
it (the intersection of ADR-0018), needed two switches and a grant per member, and its model got
the member's answer as one masked field it could not read. Now, when a person who may use the
lead asks and the lead consults a **direct** member of its team, the assignment itself is the
permission: no switch and no grant row, the member's own availability is not asked, the member
uses its own grants, and the lead's model reads the answer in the member's masked wording,
redacted once more by the lead's shield (`readableContribution.ts`). The lead may assess and
decide in its own voice; repeating the message or speaking for the member is still blocked (one
more PASS rule in the identity judge). Default terms without a grant row: all channels, no
memory, two calls a turn, fifty a day (`TEAM_CONSULTATION_TERMS`). The reading is one constant
(`LEAD_READS_MEMBER_ANSWER`). Unchanged: depth 1, direction, budgets, ledger, audience floor,
discretion, the member's own message; turns nobody started, a shared room in which not everybody
may use the lead, the instance default agent as lead and every consultation outside a team keep
ADR-0018 and ADR-0382. `consultation.ready` of the team routes is true for every member and
carries `by: 'team'`. The team routes refresh the broker's offering after a change. ADR-0384
(Proposed) is edited to match; `test/agentTeams.test.ts` now names the broker's two questions as
the only run-time reader of the relation. No migration.

**Operators:** making an agent a member of a team gives everybody who may use the lead what the
member delivers with its own rights. A lead no longer needs the systems of its team.

### Team consultation: later turns were refused, and the lead stayed silent

Seen live in `idaria-dev` on 2026-12-04 with the commit above. (1) After one answered
consultation every later one was refused with `discretion`. `discretion_flow_audit` named the
cause: `source:@idaria/memory-postgres:agent_lacks_grant`. The lead's `memory` call leaves the
plugin behind that base module as a source on the turn and on what it stored; no agent holds it
as a grant row, so the flow rule read it as a system the asked agent lacks. The broker now counts
the plugins behind the base modules as held by both agents (`baseModuleSystems`), for every
consultation. Towards a second member the turn also held the first member's source
(`source:@idaria/agent-odoo-accounting:agent_lacks_grant`): inside a team the member is now asked
with the person's own message of the turn instead of the lead's wording and starts with the
conversation's labels only, so nothing the lead read reaches it; the audit records what was held
back. Other violations, and every case outside a team, refuse as before. (2) The lead put its
assessment into a memory note and answered `NO_REPLY`. The readable result now tells it to give
the assessment the user asked for in its answer and to stay silent only when nothing beyond the
member's message was asked. The identity judge also passes "could not ask a colleague" without
what the colleague would have said. ADR-0387 items 7 and 8.

### Team routes report what the broker would do; the silence check is logged

`consultation` of `GET …/agents/:slug/team` and `PUT …/team/members/:member` said `ready: true,
by: 'team'` for every member, also when the lead is the instance default agent, for which
ADR-0387 gives no team consultation. Broker and routes now share one rule
(`consultation/teamConsultationStanding.ts`): the routes answer `ready`, `by` (`team`, `grant`
or `null`) and `reason` (`lead_is_default_agent`, `lead_not_active`, `member_not_active`,
`archetype`, or `null`). The one-time check after a silent end of a lead's turn now logs
`[consultation] silence-recheck asked|answered|kept-silent agent=<slug> turn=<id>`.

### Remembered team figures live only as long as their basis (ADR-0387 item 9)

A lead reads what its members answer and keeps conclusions. Until now those figures outlived
the assignment: with the accountant removed from the team, or its ERP grant taken away,
management could still quote the ledger from its memory, because the flow rule checks sources
only towards agents and integrations, never towards people. Now the broker marks every source
a member read for a lead that does not hold the system itself (`viaTeam` on the source label,
`readThroughTeam`), and anything that keeps such a label (a stored turn, a memorable, a plan, a
process, a memory note) is reused only while the agent reaches that system: it holds it itself,
or a direct, active member holds it (`ConsultationPort.reachableSystemsFor`, read fresh, at most
once per turn and only when a marked label is in play). The context assembler leaves such
subjects out before rendering (new `leaveOut` on `assembleForBudget`, exclusion reason
`withheld`), the session briefing is skipped in that turn, a memory note answers `view` and
edits with an error that says why, and the model gets a notice so it says that it cannot ask
anyone in its team right now instead of quoting from memory. The people egress holds the same
rule as the net (`team_source_unreachable`) with its own withheld line. Nothing is deleted: the
labels stay, and the knowledge is usable again when the member, its grant, or a grant of the
lead's own returns. Who may read it is unchanged (the conversation label), sources an agent
read itself carry no mark, and labels stored before this change are not covered. No migration:
the mark is an optional field in the stored JSON, and a damaged one reads back as unreadable.
Decided by the task coordinator under the owner's mandate of 2026-12-04; the owner released
the landing as a whole after seeing the rule and its live result (ADR-0387 item 9).

### A lead's answer from remembered team knowledge was withheld by the identity guard

Seen live in `idaria-dev` on 2026-12-04 with the commit above: with the basis back, discretion
released the remembered figure, and the lead's answer was withheld three times
(`identity_guard_blocked`, model layer, turns without a consultation). In such a turn no member
writes, so the judge had nothing to compare with and applied the strict rule of ADR-0379 to
"accounting reported …". A turn that reuses something that keeps a source read through the team
(a memory note, recalled context) while its basis holds now hands that text to the judge as
data (`IdentityJudgeRequest.teamKnowledge`, `AnswerRecordGate.noteTeamKnowledge`), with the rule
that the lead may state what this part contains and say whose figure it is, and is blocked when
it attributes to a colleague something the part does not contain or presents a memory as said
right now. No reference, no change. `labelTurnWithSubjects` now returns the labels it added.
ADR-0387 item 10.

### Team consultation with several leads of one member: tests and ADR-0387 item 11

Owner decision of 2026-12-04: an agent may have several leads (data model and routes change in
the team branch, ADR-0384). The consultation broker already decides per edge lead → member, so
no code changed here. `test/consultation/teamTwoLeads.test.ts` holds it: each lead is offered
the member and asks it, the person must be allowed to use the lead that asks, budgets are per
pair, removing one edge ends it for that lead only, and what a lead reaches for its remembered
team figures rests on its own members. ADR-0387 item 11 states the consequence: whoever may use
any one of a member's leads gets what the member delivers with its own rights.

### A lead learns its team from the kernel, each turn (ADR-0387 item 12)

Seen live in `idaria-dev` on 2026-12-04: a member added to a second lead was asked successfully,
and that lead told the person the member "does not belong to my team". Its instructions (written
by a plan) named two other members; the `consult` description listed all colleagues in one list
without saying who is in the team. The description now names the members of the agent's team as
of this turn first, says that this list takes precedence over instructions and memory, and
lists other colleagues apart (`ConsultTarget.teamMember`, from the same snapshot `consult` is
offered from, so nothing is told that is not offered). A member asked by its lead is told that
the asking agent leads a team it is a member of. The branch now includes the team branch with
several leads per agent (`8c55f4814`).

### Team consultation: five findings of the review before the first merge (ADR-0387 item 13)

Two reviews of the team branch (contracts, security) on 2026-12-04; nothing of this was live.
(1) The member's wording reached the lead's model without saying that it is data: the header of
the readable result now says so, and a line inside it cannot pose as a contribution header or as
the system's check (`asContributionData`). (2) A member's answer that repeats a surrogate of its
own shield (a name, an amount or a date of the person's message) could be read by the lead as a
real figure and calculated with: the member's turn now reports whether its shield vouches that
the wording holds none (`ConsultationRunResult.wireSurrogateFree`, set in a consultation run
only), and anything but a clear yes is interned whole, as outside a team; a redaction that ran
degraded no longer counts as redacted. A shield that cannot count its surrogates, or answers with
something that is not a number, is no yes either (`PrivacyTurnHandle.surrogateFree`). (3) A turn without an origin was read as a person's own
room on every channel: now only on web chat and API, otherwise no team. (4) In the identity
judge's user message a colleague's text or a remembered note could contain the divider `ANSWER
TO CHECK` or open a part of its own: both are neutralised in the data parts (`asJudgeData`).
(5) `consult` listed the team (name, short description) in a shared room without asking whether
everybody there may use the lead; the call itself was refused. The orchestrator now asks once
before the turn lists its tools (`ConsultationPort.teamRoomFor`,
`ConsultationTurnState.teamInRoom`), and without a yes no member is named. ADR-0387 item 9 now
states how it was decided (coordinator under the owner's mandate, landing released as a whole).

**Operators:** a lead no longer builds on a member's answer that repeats a name, an amount or a
date from the person's question; the person still gets the member's full answer.

### Added

- agent teams, co-invite and consultation within a team (#2458)

---

## [0.259.4] - 2026-12-04

### A consulted agent is bounded by the asking turn's audience, also without memory access

A consultation grant with `memoryAccess: 'none'` (the default) left the consulted agent without
any tool in a one-reader room (web chat, a 1:1 in a messenger). The broker passes the person's
user id to the consulted agent only for `discreet` memory, where recall needs it; the consulted
agent's turn then built its own audience floor for a personal room without an owner, and the
floor refused every tool with `audience unknown (no_provider)`. Seen 2026-12-04 in `idaria-dev`:
"Buchhalter" answered "kein Zugriff auf Odoo" until the grant was switched to `discreet`. A
consultation run now takes the audience floor of the turn that asked (`audienceFloorFor` in
`packages/harness-orchestrator/src/orchestrator.ts`): the consulted agent answers into that
room, so the rights of the people in it bound its tools and its field rights, as ADR-0018
states ("the intersection of … and the audience's rights"). The memory switch decides memory
only. A prohibition on the person in the room still refuses the tool. Two edge cases get stricter: a consultation from a turn without a channel origin used to run without any floor, and one from a group turn without an origin (`discreet` memory) used to see a one-reader room; both now carry the asking turn's floor. Tests:
`test/audienceFloorDefaultOn.test.ts`. No ADR: the behaviour ADR-0018 describes, one sensible fix.

### Fixed

- a consulted agent uses the asking turn's audience floor (#2457)

---

## [0.259.3] - 2026-12-04

### Fixed — the subscription login starts again with Claude CLI 2.1.336 (2026-12-04)

Connecting a Claude subscription under Admin → LLM access failed with
`POST /api/v1/admin/cli-backends/claude/login/start` → 400 with Claude CLI 2.1.336
installed. That CLI prints its sign-in URL as
`https://claude.ai/oauth/authorize?…`; the kernel looked only for
`https://claude.com/…`, found nothing in the output, waited twelve seconds and gave
up, although the CLI was waiting for its code. `cliAuthService` now recognises the
URL on both hosts, `claude.com` and `claude.ai`, and still on no other.

### Fixed

- recognise the claude.ai sign-in URL of the Claude CLI (#2455)

---

## [0.259.2] - 2026-12-04

### Identity judge reads long answers in windows; `consult` offers only available colleagues

The identity guard's judge read only the last 8,000 characters of a text. It now reads a text
over 8,000 characters in overlapping windows (8,000 characters, 2,000 shared), in parallel. One
BLOCK or one window without a verdict withholds the text, and more than 8 windows (about 50,000
characters) get no verdict. A streamed check passes `checkFrom`, so only the new text and its
context are judged (ADR-0383, measurements there). In a turn routed for a sender, `consult` lists
and asks only colleagues available to that sender. A granted colleague the sender may not address
is refused as `not_available` before it runs. That refusal, `unknown_agent` and `archetype` all
answer with the same hidden text, so a refusal does not tell which colleagues exist. Turns without
a sender consult by the grant alone (ADR-0382, supersedes item 3 of ADR-0379).

### Fixed

- judge long answers in windows; consult only available colleagues (#2454)

---

## [0.259.1] - 2026-12-04

### Merge queue deferred for a week of measurement; `scripts/landing-metrics.mjs`

The owner deferred switching on the merge queue of ADR-0381: from 2026-12-04 to 2026-12-11
`main` keeps landing with `strict` and changelog fragments (ADR-0380), and the result decides
the switch. ADR-0381 stays `Proposed` and says so in its status. The new
`scripts/landing-metrics.mjs --since <date> [--until <date>]` reports, for the pull requests
merged in a period, the `ci.yml` runs per pull request, update rounds (merge commits from
`main`, force pushes), the time from the first and the last green run to the merge, and the
files that conflicted in each merge from `main` (replayed locally with `git merge-tree`). It
reads GitHub through REST only. Baseline 2026-11-29 to 2026-12-03 (before fragments): 40
pull requests, 2.08 runs each, 39 update rounds in 20 pull requests, 17 pull requests with a
conflict, 15 of them in `docs/CHANGELOG.md`.

### Fix — a consulted agent addresses the person, not the agent that asked (2026-12-04)

Since ADR 0379 a consulted agent's answer is its own message in the conversation, read by the person
who asked. The request frame still said "write to them directly", and the colleague read "them" as the
asking agent: in the first live check Paul began with "Karen, deinen Resturlaub …". The frame now says
that the answer is read by the person and not by the asking agent, tells the colleague to address
that person and never the asking agent by name, and marks the asking agent's request as such. No
contract change.

Operator UI: `admin-ui.json` pins idaria-admin `616756b5` (#31): in the web chat a short speaker name
("Paul") is no longer painted as "P…".

### Fixed

- a consulted agent addresses the person, not the asker (#2453)

---

## [0.259.0] - 2026-12-04

### Fix — Teams chat picker: no unrelated hits, no second two-minute wait (2026-12-03)

`GET /v1/operator/agents/:slug/teams/targets?q=` matched the search text inside chat and team ids.
Meeting chat ids are base64 (`19:meeting_Mzk1ZDI4…`), so words like „mit“, „nge“ or „meeting“ put
dozens of unrelated, titled meeting chats into the „Bind a conversation“ results (live: 1,393 of
2,000 chats for „meeting“). Ids are now searched only for id-like text (`:`/`@`, or ≥ 8 hex digits
and hyphens). The directory cache also serves an expired list at once and renews it in the
background (stale-while-revalidate, TTL still 15 min; a failed renewal keeps the old list), so only
the first search after a kernel start waits for the ~2-minute chat enumeration. ADR 0378.

### Docs — README banner follows the GitHub theme (2026-12-03)

The README header is now a `<picture>` with two new banners in `docs/media/`. Dark mode shows the
light day banner (`idaria-readme-header-day.png`) and light mode shows the dark night banner
(`idaria-readme-header-night.png`), so the banner always contrasts with the page. Viewers without
`prefers-color-scheme` support get the night banner. `idaria-wordmark.png` stays in the repo but the
README no longer uses it.

### Feature — operator UI: permission templates for agents (2026-12-03)

The admin-ui pin moves to idaria-admin `2241175` (#29). The permissions dialog of an agent on the
canvas offers the templates Basis, Fachbereich and Vertraulich: they preset who may use the agent
(everyone or the people and roles named for it), in which channels, and whether colleagues may
consult it. Every change is previewed before it is applied; applying writes the availability (with
its revision, ADR 0277) and the consultation switches. A UI preset only: the kernel knows no
permission levels and stores none.

### Tooling — main lands through a merge queue (2026-12-03)

ADR 0381. `ci.yml` runs on `merge_group`, so GitHub's merge queue can test
each group (main plus up to three queued pull requests) before it merges. A
merge group is always the full run (`scope` answers `full`); `admin-ui pin`
never runs there because it holds the admin deploy key and a merge-group run
has secrets, also for fork code. A test holds both: `admin-ui-pin` is the only
job with a secret and stays limited to pull requests from this repository.

Replaces `strict` (branch up to date) and the local landing loop: with `strict`
every merge put all other pull requests behind and cost each another full run
(69 runs for 35 pull requests in the week before). Fork pull requests are
enqueued only after review. The repository's squash title becomes `PR_TITLE`
so the queue's squash subject is the PR title (ADR 0158). The ruleset switch
(require merge queue, required checks in the ruleset, `strict` off) is an
owner action; queue parameters: squash, build concurrency 3, groups of 1–3,
all-green, check timeout 30 minutes.

### Feature — a consulted agent answers as itself, or is not consulted (2026-12-03)

ADR 0379 replaces the delivery rule of ADR 0018. `consult` is refused (`not_connected`) unless the
asked agent has an identity of its own in the conversation: its own bot in a group chat, or the web
chat of a signed-in account. The shared bot never counts, and a one-to-one messenger chat has no
consultations. The refusal names the colleague, the reason and the ways out only to a person the
colleague is available to. The answer is the colleague's own message: in a messenger the kernel
posts it through the colleague's bot, in the web chat the operator UI shows it as that agent's
message (until now it showed nothing). `SemanticAnswer.contributions` lists only web contributions
and failures; `renderPlainAnswer` no longer prints "Name: …" blocks.

Identity guard: the bare fact that a colleague answered is no quote any more. After a mention of a
colleague, and for the whole answer after a `consult`, everything goes to the model layer, in
portions of at least 1,500 characters. An answer that mentions a colleague streams less fluently.

plugin-api **1.115.0**, channel-sdk **0.3.24**; chat transcripts keep `contributions`. channel-teams
0.52.0 belongs to it; an older one shows nothing twice. No migration, no new ENV variable.

Operator UI: `admin-ui.json` pins idaria-admin `d0fc488b` (#30): the colleague's own message in the
web chat, and the consultation line on the agents canvas says where it works (web chat only, or the
channels on which the colleague has a bot of its own).

### Chore — cleanup after 2026-12-03: latest flag, ADR status, flaky Postgres file, REST rule (2026-12-03)

- **`flag-latest` reads every release page.** `desktop-apps.yml` asked only the first 100
  releases for the highest one carrying the macOS feed. The API lists drafts first and the repo
  has 532 releases, so 29 stuck drafts left 71 published ones on page one; the job now uses
  `gh api --paginate`.
- **Stuck release drafts.** v0.254.3 (#2435, #2439) is published without the latest flag, so its
  notes are no longer missing. 28 older drafts (v0.181.7 … v0.249.0) remain; whether to publish
  or delete them is open. Tags stay either way.
- **ADRs 0365–0378 are Accepted.** They landed on main as Proposed; files and index follow.
- **`lifecycleCleanup.pg.test.ts` no longer nears its timeout.** It ran ~95 s of its 120 s
  file-scoped `--test-timeout` (world seed ~30 s, auto-merge ~32 s) and was killed once in #2432
  when the seed took 58 s. Auto-merge moved to `lifecycleMerge.pg.test.ts` with a world of its
  own; the test count is unchanged.
  Moving the file reshuffled the Postgres shards and exposed an order dependency:
  `postgresGrantStore.pg.test.ts` created only the 0035 grant tables but the store also reads the
  0037 denial tables, which an earlier suite in the shard used to create. It now creates both.
- **AGENTS.md:** sessions read GitHub over REST (`gh api repos/…`), not GraphQL; the shared
  GraphQL budget ran out twice on 2026-12-03.

### Tooling — changelog entries are fragments; the [Unreleased] block is archived (2026-12-03)

ADR 0380. A pull request now records its changelog entry as a file of its own,
`docs/changelog.d/<YYYY-MM-DD>-<slug>.md` (a `###` heading and a paragraph),
instead of a section under `## [Unreleased]` in `docs/CHANGELOG.md`. Of the 35
pull requests merged from 2026-11-29 to 2026-12-03, 33 wrote under the same
heading, and every pair of them conflicted; each resolution cost a full CI run
(69 runs for 35 pull requests). Two new files never conflict.

- `node .github/scripts/generate-changelog.mjs fold` backfills missing tags and
  moves each fragment into the section of the release that shipped it
  (`[Unreleased]` if none yet), then deletes it. Run by hand in a pull request
  labelled `changelog-fold`.
- New CI job `changelog fragment` (not required): fails a malformed fragment
  and a direct edit of `docs/CHANGELOG.md`, warns when code changes without a
  fragment (label `no-changelog`).
- The pin fast path of ADR 0369 now accepts a fragment as the pin bump's
  companion; `docs/CHANGELOG.md` no longer counts as one.
- The 18,270-line `[Unreleased]` block (722 sections, all shipped, v0.143.0 to
  v0.257.0) moved verbatim to
  `docs/changelog-journal-2026-07-06-to-2026-12-03.md`; `backfill` added the
  313 missing version sections. Four generated lines that quote old commit
  subjects with the former product name carry `rebrand-keep` markers.
- AGENTS.md, CONTRIBUTING.md, docs/README.md, the pull request template and
  `docs/upgrading.md` point to the fragments.

### Added

- a consulted agent answers as itself, or is not consulted (#2449)

---

## [0.258.0] - 2026-12-03

### Added

- operator UI offers permission templates for agents (#2447)

---

## [0.257.1] - 2026-12-03

### Fixed

- Teams chat search skips ids for words, renews in background (#2444)

---

## [0.257.0] - 2026-12-03

### Added

- operator UI shows the workforce as an org chart (#2443)

---

## [0.256.0] - 2026-12-03

### Added

- running turns name their origin, agents carry an area (#2442)

### Changed

- image dependency layers survive code changes (#2437)

---

## [0.255.0] - 2026-12-03

### Added

- a release is installable as soon as its images are pushed (#2432)

---

## [0.254.3] - 2026-12-03

### Fixed

- operator UI on @xyflow/react 13 and current dependencies (#2439)

---

## [0.254.2] - 2026-12-03

### Fixed

- operator UI no longer calls a quiet conversation a stale binding (#2434)

---

## [0.254.1] - 2026-12-03

### Fixed

- running turns from Teams and Telegram list the tools they call (#2431)

---

## [0.254.0] - 2026-12-02

### Added

- operator UI canvas shows the system in use, hides built-ins (#2430)

---

## [0.253.0] - 2026-12-02

### Added

- operator UI canvas searches Teams chats, shows running turns (#2428)

---

## [0.252.0] - 2026-12-02

### Added

- operators can read the turns that run right now (#2427)

---

## [0.251.0] - 2026-12-02

### Added

- let the host theme plugin UIs through role variables (#2420)

---

## [0.250.0] - 2026-12-02

### Added

- operator UI canvas gets colours, dialogs, folded stacks and activity (#2424)

---

## [0.249.2] - 2026-12-02

### Fixed

- **deps**: lift tar to 8.x and ws to 7.5.14 for the audit gate (#2425)

---

## [0.249.1] - 2026-12-01

### Fixed

- **ci**: build the macOS pgvector against the runner's SDK (#2422)

---

## [0.249.0] - 2026-12-01

### Added

- instance default agent holds only the base modules (#2416)

---

## [0.248.0] - 2026-12-01

### Added

- **registry**: seed registry.idaria.ai as the public default

---

## [0.247.0] - 2026-12-01

### Added

- operator UI gets a canvas of channels, agents and systems (#2418)

---

## [0.246.0] - 2026-12-01

### Added

- operator UI ships from byte5ai/idaria-admin (#2408)

---

## [0.245.1] - 2026-11-30

### Fixed

- migrate discretion labels and grant-use rows in the idaria instance migration (#2401)

---

## [0.245.0] - 2026-11-30

### Added

- one-time instance migration for the idaria rename (#2400)

---

## [0.244.0] - 2026-11-28

### Added

- admin views for credentials, skills, sandboxes, publish (#2384)

---

## [0.243.0] - 2026-11-28

### Added

- credential broker as granted agent capability (#2319) (#2385)

---

## [0.242.0] - 2026-11-28

### Added

- chat turns read the clock in the speaker's time zone (#2382)

---

## [0.241.2] - 2026-11-28

### Fixed

- turn clock time and CLI sub-agent MCP connect (#2378)

---

## [0.241.1] - 2026-11-27

### Fixed

- wave 8 residuals — chat ids, disclosure language, uploads (#2375)

---

## [0.241.0] - 2026-11-27

### Added

- per-user MCP connect from Teams bound to Teams SSO (#2312)

---

## [0.240.0] - 2026-11-27

### Added

- Entra directory of people as anchor for channel identities (#2335)

### Fixed

- inner tool results wait for their parent's check (#2342)
- hold only tool outputs the egress check would refuse (#2342)
- Entra sources only from Teams, mass-deprovision brake (#2335)
- review follow-ups for #2333, #2342, #2351 and #2329
- process re-key skips a legacy id another row holds (#2358)
- stdio shim kills a stubborn MCP server under run-as (#2329)
- file-announcement detector edge cases (#2351)
- a withheld streamed answer sends no tool outputs (#2342)
- bounded processMemory hides unprotected processes by id (#2334)
- a plugin's plan reads follow the shield's plan rule (#2333)
- check a turn origin against the calling plugin (#2324)

---

## [0.239.0] - 2026-11-27

### Added

- attach files in the web chat composer (#2336)
- web-chat turns state their uploads as storedAttachments (#1985)
- web-chat upload route bound to its chat (#2336)

### Changed

- append routine deliveries and transcript turns (#1753)

### Fixed

- bind a chat's graph purge to the deleting person (#1753)
- budget pre-check before a manual routine run (#2357)
- classify web-chat upload route, mark ADR-0178 refined (#2336)
- purge graph history of deleted chats and routines (#1753)
- push routine deliveries live into the open web chat (#2354)
- AI disclosure line follows the answer language (#2353)
- harden web-chat uploads after review (#2336)

---

## [0.238.1] - 2026-11-27

### Fixed

- a capability list no longer forces a file-build retry

---

## [0.238.0] - 2026-11-27

### Added

- diagrams follow their kroki endpoint at the egress
- manage_routine run_now (#2339)
- move boot-seeded settings to the ADR-0193 rule (#2299)
- move agents on memory mode off to members (#2290)
- renew expired file and diagram links (#1964)
- keep a pending topic decision's uploads for the click (#2304)
- replay a fast-lane miss's call as a tool round (#2300)

### Changed

- one system actor constant for audit rows (#2297)

### Fixed

- opaque process ids and per-entry withholding (#2296)
- trigger tool answers reach the model readable (#2339)
- agent triggers run in the person's time zone (#2339)
- tell the model why its replayed answer shows placeholders
- office export tools declare no integration effect
- classify renew route, renumber versions for landing
- retract factory model services, skip withdrawn embeds (#2298)
- close excerpt pairs on delete, allow un-retiring turns (#2295)
- run the discretion check in bulk memory promotion (#2294)
- user purge reaches all identities, ends sessions (#2292, #2293)
- bind debug-scope turns and steering to the account (#2291)
- bind /api/dev to loopback under NODE_ENV=production (#2275)
- address W32 review findings
- deliver files and diagrams from CLI turns (#2303)
- give guarded CLI sub-agents the v4 verb tools (#2301)
- allow date range filters in query_rows (#2302)

---

## [0.237.0] - 2026-11-27

### Added

- serve file producers on public MCP behind a result check
- show MCP images to the model on unmasked servers (#1920)
- give channel chats their routine deliveries as context (#2316)

### Fixed

- keep the wrapped chat agent reachable behind conversation context
- omit tokenState.storedBy when no attribution exists
- scrub old MCP input-card values from stored chats (#2311)
- drop a deleted API key's public MCP binding (#2310)
- localize the MCP OAuth callback page (#1959)
- honest MCP delegation UI and service token attribution
- cap exempt and dispatch-service tool results (#2309)
- replace a stdio MCP child after a call timeout
- carry routine deliveries as conversation context (#2317)
- revision checks for the other agent config writes (#2315)
- refuse a stale chat pin of a deleted agent (#2314)
- OAuth tokens and /setup key only in the kernel scope (#2313)
- record chat deletion in the admin audit (#2318)

---

## [0.236.0] - 2026-11-27

### Added

- <!-- rebrand-keep:start -->link channel accounts to omadia accounts in the kernel (#1995)<!-- rebrand-keep:end -->
- isolate stdio MCP servers (own user, no /data, no env)

### Fixed

- harden channel account links after review (#1995)
- per-server npm cache and honest stdio isolation limits

---

## [0.235.3] - 2026-11-27

### Fixed

- user purge reaches memories owned by the person's Teams id (#2279)
- **privacy**: stamp memories derived from unprotected turns (#2278)
- scopeGraphKey no longer passes its own output through (#2277)

---

## [0.235.2] - 2026-11-27

### Changed

- move #1986 out of this PR into its own

### Fixed

- **web-ui**: translate the kg-priorities Remove button
- list generated_objects as a kernel SQL relation (ADR-0255)
- **memory**: address review findings
- **privacy**: memory notes are restored on write, re-masked on read
- **recall**: KG priorities apply to real agents and sessions (#1820)
- **recall**: a user-corrected memory outranks older turns (#1863)
- **recall**: trust rules name the headings the chat path renders (#1856)
- **recall**: search with the real message under prompt masking (#1869)
- **recall**: full-text recall OR-matches content terms (#1822)
- **memory**: memorable knowledge lifecycle (ADR-0190)
- delete generated Office/Diagram files with chat and person
- delete generated Office/Diagram files with chat and person
- **memory**: the user purge erases one person, not co-owners
- **memory**: reaper skips plugin storage, rules follow the seed
- preserve Builder editor input across saves and templates
- localize Builder copy and generated setup labels
- confirm Agent Builder graph writes and refresh deletions
- make Builder publish outcomes and Store actions accurate
- attribute Builder previews and resolve choice cards

---

## [0.235.1] - 2026-11-27

### Fixed

- **embeddings**: address review findings
- **web-ui**: translate memory/graph admin copy, drop planning refs
- **web-ui**: graph audit tab follows the selected memory
- **memory**: page /memories, label excerpt deletions, 404 for non-owners
- **memory**: env vars seed graph backfill settings only when set (ADR-0193)
- **memory**: saved memory-backend choice survives every boot (ADR-0192)
- **embeddings**: truthful health, no setup loop, threshold provenance
- **embeddings**: consumers follow provider changes live (ADR-0194)
- **mcp**: address review — fail-closed client cleanup, confirm
- **mcp-oauth**: honest reasons, confirmed service delegation
- **mcp**: no base64 to the model, one result cap, clean KG ingest
- **mcp**: helper descriptors, fresh snapshot, grant dedupe, names

---

## [0.235.0] - 2026-11-27

### Added

- **routines**: routines page shows next run, agent, cost, translated
- agent identity saves check the revision they were read at
- **routines**: cost per run and manual runs on the trigger (ADR 0243)
- **routines**: routine and trigger turns are unattended (ADR 0242)
- **routines**: zone, next run and typed refusals in manage_routine
- **scheduler**: zone-aware cron helper and schedule check (ADR 0240)

### Fixed

- **routines**: account cleanup counts live logins, reports failures
- **routines**: review follow-ups for deliveries and cleanup
- **routines**: clean up routines with their user, chat and history
- **routines**: deliveries are part of the chat, with time and receipt
- package-missing checks include the local-dev package store
- **web-ui**: Back/forward asks before leaving unsaved agent input
- binding routes accept the kernel's web chat channel type
- **web-ui**: keep the error code when a refusal has no reason text
- **web-ui**: first-run create explains slug refusals in the UI language
- first identity save is revision-checked too (ADR-0216)
- localize slug-state refusals, renumber binding migration
- **prompts**: English summary and file-retry prompts, no caps
- **agents**: measure character sliders against the real model
- **agents**: Prompt tab shows the identity head the agent sends
- **agents**: keep the platform identity when only limits are set
- **agents**: a reused slug no longer inherits a deleted agent's state
- agent page marks assigned plugins whose package is missing
- Teams identity form warns up front when M365 is missing
- inspector names the agent's resolved model as its default
- agent create keeps input and names the rejected field
- drain/kill find the agent's web chats and report the count
- refuse bindings under channel types no channel routes
- **web-ui**: localize agent page labels, kinds, routes and axes
- agent plugin editor reseeds from the stored set after save
- **web-ui**: agent Limits tab labels, unset guard level, rule typing
- **routines**: review follow-ups for routine execution
- **routines**: refuse html/empty templates, static-only and silent runs
- **routines**: bind routines to their agent by id, pause them with it
- **routines**: cancel, time out and serialise routine runs; CLI path

---

## [0.234.0] - 2026-11-27

### Added

- system modules use the kernel provider pool (ADR-0215)

### Fixed

- narrow provider-plugin rebuilds; kernel key edits reach all
- credential migration keeps module-only keys aside
- model_unavailable reaches every turn entry point
- provider plugin config change rebuilds the LLM plugins
- agent model policy reaches the running agent and fails visibly
- **files**: readable pages for expired or missing file links
- **platform**: memoryStore@1 changes only declared, owned trees (ADR-0256)
- **platform**: recall and curation services are boundary-only (ADR-0257)
- **platform**: table guard on the borrowed graphPool (ADR-0255)
- review follow-ups for the W07-08 fixes
- **orchestrator**: transcripts stored as recording content, whole
- **plugins**: adapter probes, provider state, declared hosts
- diagrams/office setup, reinstall, signed-link docs and metadata
- **office**: strip leading = in formulas, strict xlsx type coercion
- **orchestrator**: file export needs the grant, attachment drops visible

---

## [0.233.0] - 2026-11-26

### Added

- **mcp**: structuredContent feeds the data side channel
- **mcp**: vault-backed static headers and API keys for MCP servers

### Fixed

- **builder**: dashboard page preview slug and tool input
- **builder**: redact reports, purge test creds, SkillSpector exit 1
- **builder**: runtime smoke on stub credentials, handler must run
- **builder**: codegen lists, escaping, requires, clean build errors
- **builder**: slot code travels with the spec everywhere
- **mcp**: address review — OAuth-only block, unattended scopes
- **mcp**: typed call outcomes, unattended callers, true audit caller
- **mcp**: re-send only safe calls, keep shared connections alive
- **mcp**: review follow-ups for W11-12
- **mcp-ui**: input checks, re-scan results, risk/grant errors, stdio flag, i18n
- **public-mcp**: live write limits, usage log, tool errors, binding writes

---

## [0.232.0] - 2026-11-26

### Added

- **privacy**: CLI masking, intern exemptions, dataset fixes (W05-06) (#2261)

---

## [0.231.0] - 2026-11-26

### Added

- **chat**: operator tool assigns owner-less legacy chats (#2273)

### Fixed

- **memory**: reaper, rule sync, owner-less delete, user erasure (W02) (#2264)

---

## [0.230.5] - 2026-11-26

### Fixed

- web chat, turn output and fast lane (wave 5 W15-17) (#2257)
- **memory**: separate memory between accounts (W01) (#2267)

---

## [0.230.4] - 2026-11-26

### Fixed

- audit operator changes and harden dev setup (#2250)
- **platform**: retire the last standalone grandfather row, channel-teams graphPool (#838) (#2263)
- harden Conductor scheduling and workflow authoring (#2252)

---

## [0.230.3] - 2026-11-26

### Fixed

- W00 security fast track (MCP OAuth, attachments, sinks) (#2253)
- **channels**: channel plugins get the SQL grant check and kernel-run migrations; ADR 0225 (W19-27p) (#2254)

---

## [0.230.2] - 2026-11-26

### Fixed

- **builder**: one build-status emitter, real buildN, all SSE events (#2251)

---

## [0.230.1] - 2026-11-26

### Fixed

- **graph**: undeclared plugins write no entities or facts (ADR-0169) (#2249)

---

## [0.230.0] - 2026-11-26

### Added

- **store**: show entity systems and overlaps before install (#2248)

---

## [0.229.5] - 2026-11-26

### Fixed

- **graph**: plugins declare odoo/confluence entity systems (ADR-0167) (#2247)

---

## [0.229.4] - 2026-11-26

### Fixed

- **mcp-oauth**: report dead tokens and revoke the grant on disconnect (#2243)

---

## [0.229.3] - 2026-11-26

### Changed

- **graph**: one batched neighbour read in bounded findEntities

### Fixed

- small review follow-ups (xlsx sheet names, docx tabs, admin-token warning, builder ingestFacts example) (#2246)
- **graph**: kernel node namespaces are never an entity system
- **auth**: brake wrong ADMIN_TOKEN bearers per client
- **usage**: CLI usage rows keep the 1-hour cache-write split
- **graph**: topicClustering@1 is kernel-only for plugins
- **web-ui**: readable Conductor canvas edges in dark mode
- **graph**: plugin entity writes stay in declared systems (ADR-0167)
- **cli**: CLI turns bind the graph boundary without a memory tool

---

## [0.229.2] - 2026-11-25

### Fixed

- align code with ADRs 0002, 0012, 0017, 0018 (#2237)
- admin-token gate order and 1-hour cache-write pricing (#2236)

---

## [0.229.1] - 2026-11-25

### Fixed

- topics show no content of memories the caller cannot read (#1851) (#2235)

---

## [0.229.0] - 2026-11-25

### Added

- draft previews run agent steps as tool-less turns (#2217) (#2228)

### Fixed

- plugins read the graph only through bounded services (ADR 0044) (#2233)
- **mcp-oauth**: keep refresh token and scope when a refresh omits them (#2227)

---

## [0.228.7] - 2026-11-25

### Fixed

- follow-ups from the pr-flow sweeps 2026-11-18…25 (#2229)
- one builder turn per draft, and Stop ends it on the server (#2214) (#2226)
- **office**: keep line breaks in docx text and give xlsx sheets valid unique names (#2220)

---

## [0.228.6] - 2026-11-25

### Fixed

- **orchestrator**: name the fallback model in streamed done events (#2222)
- **office**: send non-ASCII download names as RFC 6266 filename* (#2219)

---

## [0.228.5] - 2026-11-25

### Fixed

- **office**: refuse dataset columns the dataset does not have (#2221)

---

## [0.228.4] - 2026-11-25

### Fixed

- process tools read only this agent's processes (#2213)

---

## [0.228.3] - 2026-11-25

### Fixed

- graph walks show only what the viewer may see (#2212)

---

## [0.228.2] - 2026-11-25

### Fixed

- bound query_knowledge_graph to the user's own chats (#2210)

---

## [0.228.1] - 2026-11-25

### Fixed

- keep private durable knowledge out of enforce-strict rooms (#2209)

---

## [0.228.0] - 2026-11-24

### ⚠ BREAKING CHANGES

- harden Conductor webhooks (context, replay, audit, rotation) (#2033)

### Fixed

- **conductor**: prevent live agent execution in previews (#2007)
- harden Conductor webhooks (context, replay, audit, rotation) (#2033)

---

## [0.227.19] - 2026-11-24

### Fixed

- enable/disable a conductor workflow from the list (#1711) (#2197)
- **conductor**: keep timer awaits out of the operator inbox (#1712) (#2203)
- **conductor**: event slots instantiable with an empty event catalog (#2211)

---

## [0.227.18] - 2026-11-25

### Fixed

- keep builder turns alive after disconnect (#1899)
- **middleware**: detect credential forwarding in MCP tool descriptions (#2006)

---

## [0.227.17] - 2026-11-24

### Changed

- kernel drops retired plugin ids; Teams names its bot (#2201)

### Fixed

- **memory**: agents may not write, delete or move transcripts (#2216)

---

## [0.227.16] - 2026-11-24

### Fixed

- hold derived cards until the answer check, atomic label merges (#2200)
- discretion labels for recalled plans/processes and CLI turns (#2199)

---

## [0.227.15] - 2026-11-24

### Fixed

- agent names stay clear in jobs and consultations, recall card behind discretion (#2042) (#2195)

---

## [0.227.14] - 2026-11-24

### Fixed

- remaining #2042 gaps (preview retract, trigger field rights, budgets) (#2196)

---

## [0.227.13] - 2026-11-24

### Fixed

- feed humanNames from the users table (#2042) (#2193)

---

## [0.227.12] - 2026-11-23

### Fixed

- never mask an agent's own name in its own turn (#2042) (#2190)
- **memory**: make /memories/_rules read-only for agents (#2040)

---

## [0.227.11] - 2026-11-23

### Fixed

- **memory**: refuse deleting or moving a parent of the audit log (#2037)
- **memory**: refuse deleting the /memories root and plugin storage (#2034)
- **web-ui**: show the not-found text on the memory detail page (#1859) (#2026)
- run history spans a conductor workflow's versions (#1710) (#2181)

---

## [0.227.10] - 2026-11-23

### Fixed

- #2042 follow-ups — OpenAI effort, withheld answers out of memory, guard verdict, acceptance 40/40 (#2189)
- **memory**: write str_replace new_str literally (#2023)

---

## [0.227.9] - 2026-11-23

### Fixed

- **conductor**: render run placeholders in awaits and action inputs (#2173)
- **conductor**: check the id shape before the store call (#2030)
- **conductor**: deliver a cancelled run as run.cancelled (#1705) (#2021)

---

## [0.227.8] - 2026-11-23

### Fixed

- **mcp-oauth**: send the RFC 8707 resource on token requests (#2131)
- **builder**: show FAILED + Fix with Builder after reload, not IDLE (#1836)
- **transcription**: meter billed minutes and refuse non-recordings (#2083)

---

## [0.227.7] - 2026-11-23

### Fixed

- **privacy**: mask only the value — short zero-led numbers, trailing full stop (#1865, #1868) (#2093)

---

## [0.227.6] - 2026-11-23

### Fixed

- the PASS/BLOCK judges are budgeted for an always-thinking model (#2183)

---

## [0.227.5] - 2026-11-23

### Fixed

- a consultation run answers with the consulting turn's readers (#2180)

---

## [0.227.4] - 2026-11-23

### Fixed

- a self-description of the agent's limits is no replayed failure (#2042) (#2177)

---

## [0.227.3] - 2026-11-23

### Fixed

- the caller of a tool call is named like the author of a message (ADR 0032); CardSupport.asText (plugin-api 1.88.0) (#2178)

---

## [0.227.2] - 2026-11-23

### Fixed

- agent triggers found in the live Teams E2E (spec 2042) (#2176)
- the identity judge's verdict is its first word; an unavailable guard logs why (#2042) (#2175)

---

## [0.227.1] - 2026-11-23

### Fixed

- canvas turns in the agent's gateway context, the canvas socket on the front, a deterministic identity guard (#2042) (#2174)

---

## [0.227.0] - 2026-11-23

### Added

- close the open acceptance criteria of spec 2042 (#2172)

---

## [0.226.0] - 2026-11-23

### ⚠ BREAKING CHANGES

- S3c — agent plugin runtime removed, native tool results, invalid grants (#2171)

### Added

- S3c — agent plugin runtime removed, native tool results, invalid grants (#2171)

---

## [0.225.0] - 2026-11-22

### Added

- kernel bounds closing scopes and the deadline wait; private reply reference (#2090) (#2157)

---

## [0.224.1] - 2026-11-22

### Fixed

- **conductor**: start channel-triggered workflows only for the addressed agent (#2155)

---

## [0.224.0] - 2026-11-22

### ⚠ BREAKING CHANGES

- plugin contract — retired kinds, enforced gateway (S3b) (#2152)

### Added

- plugin contract — retired kinds, enforced gateway (S3b) (#2152)

---

## [0.223.0] - 2026-11-20

### Added

- reactions as an agent's own identity under an execution scope (plugin-api 1.82.0, channel-sdk 0.3.9, ADR 0027) (#2061) (#2151)

### Fixed

- ?tab= deep link hydration; archetype sync without config store (#2153)

---

## [0.222.0] - 2026-11-20

### Added

- kernel session state and link requests for facilitations (#2150)
- facilitator modes, per-facilitator defaults, channel readiness (#2147)

---

## [0.221.0] - 2026-11-20

### Added

- an agent's own bot on Telegram, Discord and Slack (S7) (#2145)

---

## [0.220.0] - 2026-11-20

### Added

- trigger firings in gateway context and as labelled turns (#2146)

---

## [0.219.0] - 2026-11-20

### Added

- plugin boundary, model gateway and plugin sandbox (S3a) (#2140)
- agents act unasked through bounded triggers; data side channel (#2141)

---

## [0.218.0] - 2026-11-20

### Added

- consultation and discretion for agents (#2047, #2079) (#2138)

### Fixed

- a facilitator resolves the people in its group, so the audience floor does not refuse every tool (#2144)

---

## [0.217.0] - 2026-11-20

### Added

- least privilege and the two builders (S2, epic #2042) (#2143)

---

## [0.216.0] - 2026-11-20

### Added

- channels and UIs, agents as colleagues (S6, #2042) (#2142)

---

## [0.215.0] - 2026-11-20

### Added

- one agent speaks — routing, speaker, identity guard (#2139)

---

## [0.214.3] - 2026-11-20

### Fixed

- Teams provisioning resumes at boot again (D40); installed entries without a package are reported (#2137)

---

## [0.214.2] - 2026-11-20

### Fixed

- a database notification is only a hint to the kernel (payload not logged, flood bounded) (#2134)
- a stopped reload bus reloads nothing and ends its session (reloadBusListen flake) (#2133)

---

## [0.214.1] - 2026-11-20

### Changed

- the kernel contract suites use the second majors; the first-major code is deleted; a switch to all needs readiness (K6.4) (#2130)

### Fixed

- a kill switch for one process finds its agent from the process (#2132)

---

## [0.214.0] - 2026-11-19

### Added

- the first majors of agentTurn, conversationMessages and conversationSend are no longer provided (K6.3) (#2129)
- the facilitation engine is found by the archetype it delivers; the database grant is no longer a trust step (K6.2) (#2127)

---

## [0.213.0] - 2026-11-19

### Added

- drop kind, the predecessor of an agent's archetype (K6.1) (#2126)

---

## [0.212.1] - 2026-11-19

### Fixed

- agentTurn@2 finds its inbound event; stale discussion reservations are released and every held conversation is visible (D35, D34) (#2125)

---

## [0.212.0] - 2026-11-19

### Added

- one answer to a mention while a facilitation is in follow-up (onAddressedMessage, K4.8) (#2123)
- an archetype plugin never gets the shared database pool; an unisolated plugin database is refused with the fix named (K3b) (#2122)
- running agent discussions under "Running processes"; remove the old facilitation lens (K5) (#2121)

### Fixed

- archetype updates ask first, the agent directory uses the app dialog, no agent while its archetype plugin is down (D32, D33) (#2124)

---

## [0.211.0] - 2026-11-19

### Added

- transcript segments as inbound events (contract and storage, no producer) (#2120)
- kernel-issued grants for a facilitation's mail and calendar operations (K4.5) (#2119)

---

## [0.210.0] - 2026-11-19

### Added

- a participant can ask a facilitator for the status in a private chat (K4.7) (#2118)
- conversationSend@2, posts and direct messages drawn from an execution scope (K4.4) (#2117)
- conversationMessages@2, message subscriptions and reads bound to a process (K4.3) (#2116)
- a gate before every provider call bounds a turn to its reservation (K4.2b) (#2115)

---

## [0.209.0] - 2026-11-19

### Added

- agentTurn@2 draws every turn from an execution scope (K4.2) (#2114)
- execution scopes, shared conversation reservations, kill switch (K4.1) (#2113)

---

## [0.208.0] - 2026-11-19

### Added

- archetype plugins get their own schema and roles; ctx.sql accessor; one-time move from public (K3a) (#2112)

### Fixed

- an archetype plugin is updated and stopped in the runtime it runs in (#2111)

---

## [0.207.0] - 2026-11-19

### Added

- end of service, guarded uninstall of archetype plugins, tombstone delete for agents (K2b) (#2110)

---

## [0.206.0] - 2026-11-19

### Added

- archetype plugins: manifest kind, enforced descriptor, registration, install confirmation (K2a) (#2109)

### Fixed

- a 403 right after creating an app registration is replication, not missing consent (#2107)

---

## [0.205.0] - 2026-11-19

### Added

- question cards, contract and kernel side (typed questions out, typed answers in) (#2105)

### Fixed

- no session-scoped Postgres state behind a transaction-mode pooler (migration locks, LISTEN, KG vector locks) (#2106)

---

## [0.204.0] - 2026-11-19

### Added

- agent archetypes, registry and agents.archetype next to kind (K1 of the spec alignment) (#2104)

---

## [0.203.4] - 2026-11-19

### Fixed

- facilitator rollout follow-up (reset confirmation, roster as the asking agent, one AI marking per post) (#2098)

---

## [0.203.3] - 2026-11-18

### Fixed

- Teams provisioning and target picker after the facilitator rollout (reset purge, bot probe, re-run rebuild, picker cache and search) (#2097)
- the channel states its native conversation id; the kernel no longer parses the session scope (#2096)

---

## [0.203.2] - 2026-11-18

### Fixed

- Teams provisioning for facilitators: bot routable before install, RSC refusals classified, target picker bounded (#2095)

---

## [0.203.1] - 2026-11-18

### Fixed

- rollout defects of native facilitators (Teams revision file, stale Hub index, facilitator 0.7.x) (#2094)

---

## [0.203.0] - 2026-11-18

### Added

- native facilitators, kernel and web-ui with the engine in a plugin (#2092)

---

## [0.202.6] - 2026-11-18

### Fixed

- **web-ui**: builder shows "waiting for your choice" instead of "likely stuck" (#2032)
- **middleware**: store integer setup fields as numbers after an edit (#2038)
- **privacy-guard**: keep the custom pattern worker ref'd while it holds a request (#2084)
- **web-ui**: switching persona templates replaces the axes (#2031)

---

## [0.202.5] - 2026-11-18

### Fixed

- **privacy**: word the record-count placeholder in German (#1883) (#2027)
- **privacy**: restore a lone name part the answer itself anchors; ask for full names (#2075)

---

## [0.202.4] - 2026-11-18

### Fixed

- **privacy**: a Teams conversation id is not an e-mail address (#2074)
- **plugins**: defer KG reactivation while extras wraps its service (#2036)
- **office**: date zip entries 1980, drop core.xml dates (#2039)
- **mcp**: render structuredContent when content yields no text (#1946) (#2028)

---

## [0.202.3] - 2026-11-18

### Fixed

- **skills**: risk scan detects German verbs starting with an umlaut (#1801) (#2024)
- **conductor**: fail a webhook.post step on a non-2xx response (#1703) (#2019)

---

## [0.202.2] - 2026-11-18

### Fixed

- **conductor**: webhook delivery failures name their cause (#1704) (#2020)

---

## [0.202.1] - 2026-11-18

### Fixed

- **conductor**: facilitation pattern v6 — definition of done as worded (#2071)

---

## [0.202.0] - 2026-11-17

### Added

- EUR view and cache savings on the usage dashboard (#2029)

---

## [0.201.5] - 2026-11-16

### Fixed

- restore Node activation after orb snapshot startup

---

## [0.201.4] - 2026-11-16

### Fixed

- **conductor**: a rejection no longer takes an unguarded edge (#1698) (#1833)

---

## [0.201.3] - 2026-11-16

### Fixed

- **conductor**: record why a run failed (#1699) (#1837)
- **conductor**: disabled endpoint must not consume the delivery id (#1913)
- **webhooks**: missing Content-Type no longer fails the HMAC (#1700) (#1850)

---

## [0.201.2] - 2026-11-16

### Fixed

- **conductor**: trigger payloads cannot steer the loop budget (#1702) (#1926)

---

## [0.201.1] - 2026-11-06

### Fixed

- **store**: offer the hub version over a stale download (#1686)

---

## [0.201.0] - 2026-11-05

### Added

- <!-- rebrand-keep:start -->**canvas**: move the canvas packages to omadia-ui-support (#1682)<!-- rebrand-keep:end -->
- **chat**: send captureDisclosure on the stream's done event (#1681)

### Fixed

- Admin API gaps for duplicates, skill ack, workflow version (#1680)

---

## [0.200.4] - 2026-11-05

### Fixed

- **mcp**: stop reading failed auth discovery as "not protected" (#1685)

---

## [0.200.3] - 2026-11-04

### Fixed

- **builder**: Teams data router fails closed, compat.core >=1.51 (#1683)

---

## [0.200.2] - 2026-11-04

### Fixed

- **desktop**: usage ledger, chat footer, memory noise and admin copy (#1679)
- **desktop**: one module instance, clean kernel exit, usable update dialog (#1678)

---

## [0.200.1] - 2026-11-04

### Fixed

- **providers**: assign a CLI that was already signed in (#1677)

---

## [0.200.0] - 2026-11-03

### Added

- **canvas**: generic LLM-free row details through the agent's detail tool (#1676)

### Fixed

- **fast-path**: an itemsPath that resolves to nothing uses the one record array (#1675)

---

## [0.199.0] - 2026-11-03

### Added

- **fast-path**: plan a sub-agent's own read tools (fast_path_agent_tools) (#1674)

---

## [0.198.1] - 2026-11-03

### Fixed

- **fast-path**: a confident 'no source fits' from the Jev turn gate is a model turn (#1672)

---

## [0.198.0] - 2026-11-03

### Added

- **canvas**: chart wishes stay data turns on the canvas; badge steps (#1671)
- **fast-path**: Jev turn gate — one request per turn, slot filling, Jev for recall/significance/verifier (#1670)

### Fixed

- **canvas**: ui.layout reports the table when a chosen chart does not fit (#1673)

---

## [0.197.0] - 2026-11-03

### Added

- **canvas**: Jev builds the canvas view, layout decision, trace steps (#1669)

---

## [0.196.0] - 2026-11-03

### Added

- **fast-path**: decisionModel@1 gate before triage, MCP reads, Jev badge in web chat (#1668)

---

## [0.195.2] - 2026-11-02

### Fixed

- **routines**: web chat passes the turn's orchestrator to manage_routine (#1667)

---

## [0.195.1] - 2026-11-02

### Fixed

- **docs**: correct versions in the 2026-10-28 dependency entry (#1666)

---

## [0.195.0] - 2026-11-01

### Added

- **platform**: kernel teams-sso route auth for Teams tabs (#1653)

---

## [0.194.1] - 2026-11-01

### Fixed

- **usage**: price unknown on the dashboard, prompt hygiene (#1652)

---

## [0.194.0] - 2026-10-31

### Added

- **privacy**: auto-approve non-personal fields, bulk accept (#1651)

### Changed

- **orchestrator**: the save-as-memory excerpt no longer holds back the verifier (#1650)

---

## [0.193.1] - 2026-10-30

### Changed

- **verifier**: log wall time and tokens of the extractor and judge calls (#1641)

### Fixed

- **web-ui**: a refused send appends no ghost bubble to the chat (#1649)

---

## [0.193.0] - 2026-10-30

### Added

- **store**: boolean setup fields as a Ja/Nein switch after install (#1644)

### Changed

- **verifier**: low effort for its model calls; adapter drops effort a model cannot take (#1647)

---

## [0.192.0] - 2026-10-30

### Added

- **conductor**: missing-connector cards with inline MCP connect, people directory, MCP tools as action steps (#1643)

### Fixed

- **plan-runner**: a delegation advances one step per successful inner call (#1648)
- **privacy**: list seeded fields as not_seen_yet on the page (#1645)
- **fast-path**: planner — generic role words are not name filters (#1646)

---

## [0.191.0] - 2026-10-30

### Added

- **privacy**: Odoo relation pre-fetch; fly-deploy.sh; deflake #1622 (#1642)

### Changed

- **extras**: low effort, no thinking for the recall judge and the excerpt (#1639)

---

## [0.190.2] - 2026-10-30

### Changed

- **orchestrator**: overlap recall with onBeforeTurn, skip plan gate on simple turns (#1640)

### Fixed

- **chat-sessions**: list only chats created in the web UI (#1637)
- **fast-path**: an empty result hands the turn to the agent (#1636)

---

## [0.190.1] - 2026-10-30

### Changed

- **orchestrator**: prefetch the /memories index instead of an opening model round (#1633)

### Fixed

- **orchestrator**: an empty memory tree is an empty index, not a skipped prefetch (#1635)

---

## [0.190.0] - 2026-10-30

### Added

- **privacy**: suggest non-personal fields + field classification page (#1630)

### Changed

- **sub-agents**: SUB_AGENT_EFFORT bounds sub-agent thinking (#1632)
- **orchestrator**: stable prompt first + 1-hour prompt cache; fewer tool rounds (#1634)

---

## [0.189.1] - 2026-10-30

### Fixed

- **fast-path**: answer cache — check summaries with their format tokens filled in (#1631)

---

## [0.189.0] - 2026-10-30

### Added

- **privacy**: operator-listed non-personal fields as labels (#1556) (#1629)

---

## [0.188.1] - 2026-10-29

### Changed

- **canvas**: answer-cache hit builds the skeleton from the plan — no composer call (#1628)

### Fixed

- **fast-path**: answer cache — column headers get pattern checks, not the person detector (#1627)

---

## [0.188.0] - 2026-10-29

### Added

- **fast-path**: zero-LLM answer cache for repeated question shapes (#1625)
- **fast-path**: partner money labels, learned rankings, variant + generic-tool switches (#1623)

### Fixed

- **fast-path**: answer cache — a span that only masked a slot sentinel is no personal data (#1626)
- **verifier**: contradict a missing reference only on reference models (#1624)

---

## [0.187.5] - 2026-10-29

### Fixed

- **privacy**: masking correctness and data rendering (S3-B) (#1615)
- **security**: no grant-less orchestrator behind any shared path (#1621)

---

## [0.187.4] - 2026-10-29

### Fixed

- **verifier**: accept a leave total over every request, not only approved (#1617)
- **privacy**: link the receipt card by receipt id (#1619)

---

## [0.187.3] - 2026-10-29

### Fixed

- **plugins**: all runtimes claim public_paths; Builder spec field (#1616)
- **privacy**: make Privacy Shield receipts and posture truthful (#1612)

---

## [0.187.2] - 2026-10-29

### Changed

- **ui-orchestrator**: split plugin.ts into cohesive modules (#1614)

### Fixed

- **canvas**: many2one cells show the name, not the raw [id, "Name"] pair (#1618)

---

## [0.187.1] - 2026-10-29

### Fixed

- **fast-path**: per-group rankings go to the agent; planner cuts a top N with take (#1611)
- **verifier**: confirm Odoo answers, scoped totals, turn ids, AI disclosure (#1613)
- **receipts**: chain tamper evidence for truncation and retention (#1609)
- **orchestrator**: choice cards, per-agent quality guard, CLI tools, plan mapping (#1610)

---

## [0.187.0] - 2026-10-29

### Added

- **fast-path**: generic planner specs for every plugin read tool (#1607)

### Fixed

- **security**: session-gate /p/ routes, scope native plugin tools (#1608)

---

## [0.186.0] - 2026-10-29

### Added

- **canvas**: human headers for agent tables, recipes for sorted/top-N datasets (#1606)

---

## [0.185.1] - 2026-10-29

### Changed

- **fast-path**: speculative planner, mask only user text once per turn (#1604)

### Fixed

- **privacy**: intern envelope tool results as their records; protocol keys become metadata (#1605)

---

## [0.185.0] - 2026-10-29

### Added

- **fast-path**: router + forced planner, recipes for agent-filled tables, LLM-free action variants (#1603)

---

## [0.184.0] - 2026-10-29

### Added

- **canvas**: LLM-free row details + {currency} summary token (#1602)

---

## [0.183.2] - 2026-10-29

### Fixed

- **fast-path**: self-test findings — JSON-only first attempt, limit 100 for lookups, human headers, required summary shape (#1600)

---

## [0.183.1] - 2026-10-29

### Fixed

- **fast-path**: five live findings — persist plans/recipes in a fixed scope, default summary, interactive masking, tolerant JSON (#1595)

---

## [0.183.0] - 2026-10-28

### Added

- **fast-path**: one triage + deterministic fast path for every orchestrator, PII sidecar priority lane (#1594)

### Fixed

- **privacy**: name-like C1 spans only in the backfill (#1540) (#1593)

---

## [0.182.0] - 2026-10-28

### Added

- **canvas**: learning fast path — learn read plans from agent turns, reuse them tenant-wide (#1591)
- **privacy**: provenance backfill for legacy content (#1540) (#1592)

---

## [0.181.10] - 2026-10-28

### Changed

- **canvas**: fast path knows the Odoo schema, sums safely, composes without thinking (#1590)
- **privacy**: cache C1 detection per stored turn, cap the canvas recall tail (#1589)

### Fixed

- **verifier**: count odoo_query as a live Odoo read (#1588)

---

## [0.181.9] - 2026-10-28

### Changed

- **canvas**: stream the skeleton, cut per-turn overhead, add a deterministic fast path (#1586)

### Fixed

- **privacy**: close pre-existing Shield leak paths (#1540) (#1587)

---

## [0.181.8] - 2026-10-28

### Fixed

- **privacy**: close residual Privacy Shield leaks (S2-N15) (#1539)
- **store**: one tab per plugin, honest hub tags, hub permissions, search (#1517)

---

## [0.181.7] - 2026-10-28

### Fixed

- **privacy**: block guard uninstall under policy, recall skips unprotected (#1537)
- **ui-orchestrator**: declare privacyRedact so datasetId canvas publishes work (#1533)

---

## [0.181.6] - 2026-10-28

### Fixed

- **privacy**: masking edge cases (#1525, #1528, #1529) (#1532)
- **middleware**: integer setup defaults, receipt seq order, fenced Haiku JSON (#1524, #1526, #1527) (#1531)
- **plugins**: built-in versions, sticky uninstall, shared attach (#1520)

---

## [0.181.5] - 2026-10-28

### Fixed

- **orchestrator**: recall ignores unevidenced plan steps, retract preamble preview (#1530)
- **privacy**: surface shield config in UI, fix false/empty masking (#1516)
- **plugins**: one error contract for upload, Hub and builder (#1519)

---

## [0.181.4] - 2026-10-28

### Fixed

- **orchestrator**: honest plan step status and no tool-call preamble in answers (#1502, #1500, #1476) (#1522)
- **plugins**: report activation state truthfully across store and API (#1523)
- **plugins**: propagate plugin changes to dependents and vaults (#1521)

---

## [0.181.3] - 2026-10-28

### Fixed

- **compose**: swap vanished MinIO for SeaweedFS (#1506) (#1514)
- **registry**: bound and cache registry fetches, surface failures, seed once, audit changes (#1518)
- **web-ui**: plugin UI host keeps state and names the plugin (#1512)

---

## [0.181.2] - 2026-10-28

### Fixed

- **store**: honour boolean setup defaults and show saving progress (#1464, #1475) (#1513)

---

## [0.181.1] - 2026-10-28

### Fixed

- **plugins**: guard plugin downgrades, keep a rollback copy (#1455) (#1511)

---

## [0.181.0] - 2026-10-28

### Added

- **plugins**: probe plugin credentials on activation (#1453) (#1485)

### Fixed

- **plugins**: record activation failures on plugin update (#1452) (#1473)
- **llm**: restore built-in provider on provider-plugin uninstall (#1451) (#1472)

---

## [0.180.2] - 2026-10-28

### Fixed

- **web-ui**: 404 plugin UI host page with no bundle (#1454) (#1486)

---

## [0.180.1] - 2026-10-16

### Fixed

- durable run state for ephemeral facilitation runs (#1430)
- **verifier**: drop the 'Hinweis' paragraph on unconfirmed answers (#1431)

---

## [0.180.0] - 2026-10-16

### Added

- **cli**: give the subscription CLI a turn-scoped memory tool (#1426)

---

## [0.179.1] - 2026-10-16

### Fixed

- **web-ui**: answer HTTP 404 for notFound() pages (#1428)

---

## [0.179.0] - 2026-10-16

### Added

- **plugins**: {en, de} manifest text, in-tree translations, CI checks (#1427)

---

## [0.178.9] - 2026-10-16

### Fixed

- **i18n**: render install and upload errors in the UI locale (#1422)

---

## [0.178.8] - 2026-10-16

### Fixed

- **privacy**: keep v4 table-render rows out of the model's tool_result (#1402) (#1412)
- **memory-purge**: delete history, honest re-seed, real audit actor (#1424)
- **tools**: offer channel-bound tools only on turns that can serve them (#1416)
- **kernel**: keep tools, extras and discovered model across reactivation (#1419)

---

## [0.178.7] - 2026-10-16

### Fixed

- admin settings, webhook errors and help copy (C11) (#1413)
- **plugin-ui**: scoped plugin UI route + shared boundary presets (#1414)
- **usage**: correct cost dashboard and close ledger gaps (#1421)
- **auth**: readable admin audit trail, strict user admin (C07) (#1415)

---

## [0.178.6] - 2026-10-16

### Fixed

- **usage-telemetry**: bill Haiku 5.5 prompts over 100k at the long-context rate (#1389) (#1411)
- platform health reporting and degraded-mode UX (#1420)

---

## [0.178.5] - 2026-10-16

### Fixed

- **api-keys**: known scopes, expiry/owner/delete, admin audit trail (#1425)
- **cli**: fail CLI turns honestly and persist them like API turns (#1418)
- **security**: tool refusals, SEO SSRF gaps, MCP outbound guard (#1423)

---

## [0.178.4] - 2026-10-16

### Fixed

- **orchestrator**: keep sub-agent system prompt stable on wrap-up (#1417)
- <!-- rebrand-keep:start -->JSON error responses and an omadia 404 page (C09) (#1410)<!-- rebrand-keep:end -->
- **dev-endpoints**: loopback guard covers all /api/dev; compose sets public URLs (#1409)

---

## [0.178.3] - 2026-10-16

### Fixed

- **update**: honest update page, release-check backoff, versions (#1408)

---

## [0.178.2] - 2026-10-15

### Fixed

- **verifier**: check rendered answers by their prose, not withhold (#1407)

---

## [0.178.1] - 2026-10-15

### Fixed

- **kernel**: re-bind domain tools when the orchestrator plugin re-activates (#1406)

---

## [0.178.0] - 2026-10-15

### Added

- **orchestrator**: sub-agents fall back to the orchestrator's model (#1405)

---

## [0.177.3] - 2026-10-14

### Fixed

- **anthropic**: replay thinking blocks in the tool loop (#1207) (#1355)
- **orchestrator**: no tool escalation into a text-only sub-agent turn (#1404)
- **builder**: de-tool the pure-LLM agent boilerplate (#1217) (#1308)
- **auth**: cookie Secure follows the connection, not a client header (#1356)

---

## [0.177.2] - 2026-10-14

### Fixed

- **auth**: user_disabled erst nach der Passwortprüfung (#1311) (#1357)
- **usage-telemetry**: price the 5.5 generation and Fable (#1307)
- **orchestrator**: budgets cover thinking, clamped per model (#1210) (#1301)

---

## [0.177.1] - 2026-10-14

### Fixed

- **orchestrator**: direct-line note survives its token cap (#1209) (#1302)
- **orchestrator**: size screener and persona budgets for thinking (#1309)

---

## [0.177.0] - 2026-10-14

### Added

- **conductor**: audience framing replaces prompt word caps (#1234) (#1305)

---

## [0.176.0] - 2026-10-09

### Added

- Antwortumfang im Web-Chat (Stream-done + Buttons) (#1373)

---

## [0.175.0] - 2026-10-09

### Added

- Antwortumfang pro Turn (Phase 3) (#1372)

---

## [0.174.1] - 2026-10-09

### Fixed

- **admin-settings**: accept keys of hot-installed providers (#1371)

---

## [0.174.0] - 2026-10-09

### Added

- Antwortumfang pro Agent (Identity-Tab, Migration 0063) (#1370)

---

## [0.173.0] - 2026-10-09

### Added

- answer_verbosity — Antwortumfang als Orchestrator-Setup-Feld (#1369)

---

## [0.172.0] - 2026-10-08

### ⚠ BREAKING CHANGES

- **verifier**: release unconfirmed enforce answers with a note (#1367)

### Added

- **verifier**: release unconfirmed enforce answers with a note (#1367)

---

## [0.171.6] - 2026-10-08

### Fixed

- **verifier**: strip citation markers, keep their records (#1366)

---

## [0.171.5] - 2026-10-08

### Fixed

- **verifier**: strict record_claims tool, claim-sized token budget (#1365)

---

## [0.171.4] - 2026-10-08

### Fixed

- **verifier**: one repair for an unusable claim extraction (#1364)

---

## [0.171.3] - 2026-10-07

### Fixed

- **orchestrator**: resolve Teams sender before run-trace ingest (#1362)
- **conductor**: route the default Teams bot like chat does (#1361)

---

## [0.171.2] - 2026-10-07

### Fixed

- **verifier**: honest withhold causes and working citation retries (#1360)

---

## [0.171.1] - 2026-10-07

### Fixed

- **deps**: @modelcontextprotocol/sdk 1.32.1 (GHSA-6qxp-vccf-f47h) (#1363)

---

## [0.171.0] - 2026-10-06

### Added

- **memory-ui**: member groups in the memory browser (#1353)

---

## [0.170.1] - 2026-10-06

### Fixed

- **deps**: sharp 0.35.5 (GHSA-wq5f-xc86-pv6w) (#1354)

---

## [0.170.0] - 2026-10-06

### Added

- **memory**: members notes belong to the people present (#1348)

---

## [0.169.0] - 2026-10-06

### Added

- **memory**: members mode — knowledge belongs to the people present (#1340)

---

## [0.168.9] - 2026-10-06

### Fixed

- **cli-gate**: deny CLI 2.1.291's OfferChromeSetup built-in (#1313)
- **memory**: enforce-strict keeps other channels' conversations out (#1312)

---

## [0.168.8] - 2026-10-06

### Fixed

- **deps**: proxy-addr 2.0.8 and source-map-js 1.2.2 (#1316)

---

## [0.168.7] - 2026-10-05

### Fixed

- **kg**: store an API-key turn's run trace under the canonical user (#1306)

---

## [0.168.6] - 2026-10-05

### Fixed

- **web-ui**: explain a fresh install on the orchestrator page (#1304)

---

## [0.168.5] - 2026-10-05

### Fixed

- **cli-gate**: read the CLI 2.1.286+ tool layout in the deny-list guard (#1303)

---

## [0.168.4] - 2026-10-04

### Fixed

- **desktop**: the wizard shows the recovery key of the folder it sets up, kernel pools accept only SCRAM (#1287)

---

## [0.168.3] - 2026-10-04

### Fixed

- **security**: sign-out reports a failed revocation, one password policy, builder streams end with the session, sandbox limits enforced (#1286)

---

## [0.168.2] - 2026-10-02

### Fixed

- **privacy**: close clamp, exempt-error and log gaps at dispatch (#1284)

---

## [0.168.1] - 2026-10-02

### Fixed

- **plugins**: load tool plugins on older hosts, enforce compat.core at install (#1279)
- **privacy**: mask the stored text the memory jobs send to their model (#1282)

---

## [0.168.0] - 2026-10-02

### Added

- **prompts**: prompt audit cleanup with refusal handling and structured output (#1278)

### Fixed

- **privacy**: screen and score the masked turn text (#1281)
- **privacy**: mask replayed answers and refuse table uploads in read_attachment (#1277)
- **desktop**: web permissions only for the app's own pages; quiet quit during first load; flush the log (#1276)
- **routines**: deliver web-chat routines into the originating chat (#1206)

---

## [0.167.17] - 2026-10-02

### Fixed

- **credentials**: harden broker egress, response and wire-path checks (#1205)
- **providers**: keep model class refs selectable per agent (#1204)

---

## [0.167.16] - 2026-10-02

### Fixed

- **prompts**: prompt-audit follow-ups from Sophie (#1211, #1213–#1216) (#1275)

---

## [0.167.15] - 2026-10-02

### Fixed

- **desktop**: move to Electron 44, refresh the build toolchain (#1271)

---

## [0.167.14] - 2026-10-02

### Fixed

- **verifier**: honest states, enforce buffering, replay-safe retries (#1267)

---

## [0.167.13] - 2026-10-01

### Fixed

- **desktop**: password-only embedded Postgres with a kernel role (#1264)

---

## [0.167.12] - 2026-10-01

### Fixed

- **privacy**: shield verifier and tool errors; safe office formulas (#1265)

---

## [0.167.11] - 2026-10-01

### Fixed

- **auth**: rate-limit sign-in and first-admin setup (#1263)

---

## [0.167.10] - 2026-10-01

### Fixed

- **auth**: revocable sessions, socket expiry, setup token, actors (#1262)

---

## [0.167.9] - 2026-10-01

### Fixed

- **desktop**: renderer trust boundary, secret store, update notice (#1257)

---

## [0.167.8] - 2026-10-01

### Fixed

- **deps**: raise axios and next past new advisories (#1258)
- harden the operator front, updater network and sandbox (#1256)

---

## [0.167.7] - 2026-09-30

### Fixed

- **web-ui**: validate login and setup return URLs by origin (#1254)

---

## [0.167.6] - 2026-09-30

### Fixed

- **deps**: resolve npm advisories in middleware and web-ui (#1240)

---

## [0.167.5] - 2026-09-25

### Fixed

- forward CLI turn budget to registry agents, harden budget field (#1202)

---

## [0.167.4] - 2026-09-25

### Changed

- **channels**: per-route WebSocket auth and frame caps (#1201)

### Fixed

- **credentials**: bind credential asks to the session (#1203)

---

## [0.167.3] - 2026-09-25

### Fixed

- **providers**: rebuild extras when orchestrator provider changes (#1200)

---

## [0.167.2] - 2026-09-25

### Fixed

- **cli**: spawn the runtime-installed claude on every CLI path (#1199)

---

## [0.167.1] - 2026-09-25

### Fixed

- **plugins**: guard in-tree plugin ZIPs, restore office guide (#1195)
- **orchestrator**: declare privacy_profile inert, stop rebuilds (#1194)
- **orchestrator**: forward observer and AskOptions through createCliSubAgent (#1193)
- **orchestrator**: count capture-filtered turns (#1192)

---

## [0.167.0] - 2026-09-25

### Added

- **auth**: "I'm still here" session renewal with absolute cap (#1190)
- **teams**: persist structured Teams provisioning error code (#1189)

### Fixed

- **web-ui**: state when privacy receipts are actually written (#1191)

---

## [0.166.6] - 2026-09-25

### Fixed

- **subscription-clis**: paste prompt decides the login mode (#1188)
- **llm**: resolve sub-agent class refs on every provider (#1187)
- **middleware**: invalidate provider pool on credential writes (#1186)
- **desktop**: shell dialogs follow the UI language, not the OS locale (#1185)

---

## [0.166.5] - 2026-09-25

### Fixed

- **web-ui**: stop header nav overlapping controls at ~1100 px (#1184)
- **bootstrap**: purge agent bindings on bootstrap auto-removals (#1183)
- **platform**: scope ctx.tools.invoke('memory') to the caller (#1182)

---

## [0.166.4] - 2026-09-25

### Fixed

- **routines**: manage_routine works on core-dispatched channels (#1197)

---

## [0.166.3] - 2026-09-24

### Fixed

- **orchestrator**: replay chat history on the CLI path (#1180)

---

## [0.166.2] - 2026-09-24

### Fixed

- **dashboard**: dead middleware no longer ticks setup step 1 (#1179)
- **onboarding**: count only operator-installed plugins (#1178)
- point first-run copy at the pages that still exist (#1177)
- **web-ui**: render timestamps in the operator's timezone (#1176)
- **plan-runner**: harden processReuseThreshold parsing (#1175)

---

## [0.166.1] - 2026-09-24

### Fixed

- **datasets**: guard non-uuid dataset_id, keep the turn alive (#1174)
- **orchestrator**: mark degraded turns, drop fake success (#1173)
- **orchestrator**: rejected tool no longer kills stream turn (#1172)
- **context**: decouple session tail from capture filter (#1171)
- **privacy-shield**: never intern control-flow tool results (#1170)

---

## [0.166.0] - 2026-09-24

### Added

- **web-ui**: per-turn routing toggle on LLM-access page (#1167)

### Fixed

- **usage-telemetry**: attribute cost-ledger rows to turn + call time (#1169)
- **agent-identity**: boundaries override the sycophancy guard (#1166)

---

## [0.165.1] - 2026-09-24

### Fixed

- splice custom boundary lines verbatim (#1165)
- **desktop**: name the log file in loading and setup error hints (#1163)

---

## [0.165.0] - 2026-09-24

### Added

- **desktop**: sign Windows installers via Azure Trusted Signing (#559)

---

## [0.164.1] - 2026-09-23

### Fixed

- **orchestrator**: tell the user when the model refuses a turn (#1161)

---

## [0.164.0] - 2026-09-23

### Added

- **model-discovery**: surface vendor models no rule classifies (#1162)

---

## [0.163.5] - 2026-09-23

### Fixed

- **orchestrator**: stop advertising #1143 kernel natives twice (#1160)

---

## [0.163.4] - 2026-09-23

### Fixed

- **orchestrator**: never offer the same tool name twice (#1159)

---

## [0.163.3] - 2026-09-23

### Fixed

- **llm**: offer Claude Fable, degrade forced tool_choice on Opus 5.5 / Fable 5.1 (#1157)

---

## [0.163.2] - 2026-09-21

### Fixed

- **plan-runner**: declare reuseProcesses + processReuseThreshold setup fields (#1103) (#1141)

---

## [0.163.1] - 2026-09-21

### Fixed

- mark privacy-render answers on the public API stream (#1105) (#1138)

---

## [0.163.0] - 2026-09-21

### Added

- **channel-api**: bind agents to the Public API channel per API key (#1106) (#1137)

---

## [0.162.0] - 2026-09-21

### Added

- label API-turn receipts channel=api + emit done.receiptId (#1107) (#1126)

### Fixed

- **orchestrator**: gate get_chat_participants on the per-turn roster (#1108) (#1125)

---

## [0.161.2] - 2026-09-21

### Fixed

- **channel-api**: reject unknown fields and missing Content-Type on public chat (#1109) (#1122)

---

## [0.161.1] - 2026-09-21

### Fixed

- **web-ui**: pass explicit now to relativeTime on providers page (#1060)

---

## [0.161.0] - 2026-09-18

### Added

- encrypt uploaded PII cells at rest, decrypt only server-side (#1124)

---

## [0.160.2] - 2026-09-18

### Fixed

- cap chat renders at 50 rows instead of letting channels tear the table (#1123)

---

## [0.160.1] - 2026-09-18

### Fixed

- serve signed /documents and /diagrams downloads without a session (#1120)

---

## [0.160.0] - 2026-09-17

### Added

- link keys + v4_union/v4_distinct for cross-file dataset dedup (#1119)

---

## [0.159.2] - 2026-09-11

### Fixed

- **embeddings**: table-wide emptiness check + lock for column rebuild

---

## [0.159.1] - 2026-09-11

### Fixed

- **ui**: Runde 5 W4 shell dialogs, chat status, redirect, RSC timeout

---

## [0.159.0] - 2026-09-10

### Added

- **subscription**: Runde 5 W3 parity on the CLI path (OM-82/101/103/104)

---

## [0.158.2] - 2026-09-10

### Fixed

- **memory**: Runde 5 W2b memory features on the orchestrator provider
- **embeddings**: Runde 5 W2 keyless adapter on subscription (OM-97/98/99)
- **boot**: Runde 5 W1 boot robustness (OM-87/88/89/93/95)

---

## [0.158.1] - 2026-09-10

### Fixed

- **cli**: Runde 5 W0 hotfix (OM-85/86/94/104)

---

## [0.158.0] - 2026-09-08

### Added

- **llm**: live model discovery from the vendor APIs, class refs as defaults (#1058)

---

## [0.157.0] - 2026-09-07

### Added

- **web-ui**: Agent-Detailseite als Tabs statt One-Pager (#1057)

---

## [0.156.0] - 2026-09-07

### Added

- **agents**: Peer-Chat-Picker zeigt Chat-Namen statt Conversation-IDs (#1056)

---

## [0.155.0] - 2026-09-07

### Added

- **agents**: Peer-Chats aus der Bot-Präsenz wählen statt Conversation-IDs tippen (#1055)

---

## [0.154.1] - 2026-09-07

### Fixed

- **bootstrap**: kein zweiter embeddingClient@1-Provider beim Boot (#1053)

---

## [0.154.0] - 2026-09-04

### Added

- W4 — Modell- und Peers-Sektion, Dashboard/Inspector/Providers-UI (#1040)
- W3 — Provider-Fallback ausführen: ein Hop, Breaker, Persona je Family (#1039)

---

## [0.153.0] - 2026-09-04

### Added

- **embeddings**: make the keyless embedder installable from the admin page (#1042)
- W2 — model_policy je Agent, Persona je Model-Family, Effort Ende-zu-Ende (#1038)

---

## [0.152.0] - 2026-09-04

### Added

- **embeddings**: a keyless embedding provider — the other half of OM-84 (#1041)
- W1 — Peer-Gate (Start, Äußerung, Roster) + Provider-Pool (#1037)

---

## [0.151.0] - 2026-09-04

### Added

- W0 — Receipt-Attribution, effort-Vertrag, Agent-zu-Agent-Schalter, peer_delivery (#1036)

---

## [0.150.1] - 2026-09-04

### Fixed

- <!-- rebrand-keep:start -->**desktop**: stop shipping omadia.Setup.0.1.0.exe — repair the entry-point guards (#1034)<!-- rebrand-keep:end -->

---

## [0.150.0] - 2026-09-04

### Added

- beliebig viele Teilnehmer, dynamische Länge und Tipp-Anzeige (#1032)

---

## [0.149.2] - 2026-09-04

### Fixed

- Diskussions-Tool live lauffähig machen (#1027)

---

## [0.149.1] - 2026-09-04

### Fixed

- scope routine actions, unify the sandbox-listen guard (#1028)
- close the last three round-4 open items (#1023)

---

## [0.149.0] - 2026-09-04

### Added

- Themenkonversation direkt aus dem Teams-Chat starten (#1026)

---

## [0.148.0] - 2026-09-04

### Added

- zwei Agenten führen eine Themenkonversation als eigene Teams-Bots (#1021)

---

## [0.147.17] - 2026-09-03

### Fixed

- close the CLI spawn gate, clear the round-4 leftovers (#1020)
- subscription login hands off to the orchestrator, chat 503s explain themselves (OM-73, OM-76, OM-77, OM-79, OM-80) (#1013)

---

## [0.147.16] - 2026-09-03

### Fixed

- close the subscription-CLI process boundary (OM-81, OM-82, OM-83) (#1009)
- dashboard and readiness banner tell the truth about the runtime (OM-72, OM-74, OM-75, OM-78, OM-84) (#1012)

---

## [0.147.15] - 2026-09-03

### Fixed

- **desktop**: mDNS no longer renames the Mac, shell dialogs get a parent (OM-70, OM-71) (#1010)

---

## [0.147.14] - 2026-09-02

### Fixed

- a dropped connection on a release runner no longer strands the release (#990)

---

## [0.147.13] - 2026-09-02

### Fixed

- a plugin granted to a running agent works now, not after the next restart (#989)

---

## [0.147.12] - 2026-09-01

### Fixed

- answer marketplace search from the cached catalog when only the registry's search is broken (#988)

---

## [0.147.11] - 2026-09-01

### Fixed

- MCP marketplace search failed slowly and silently instead of fast and legibly (#987)

---

## [0.147.10] - 2026-09-01

### Fixed

- work started by a message to a bot runs as that bot's agent, or not at all (#986)

---

## [0.147.9] - 2026-09-01

### Fixed

- a provisioned bot answers with its own agent's rights or not at all (#984)

---

## [0.147.8] - 2026-09-01

### Fixed

- let the FIRST Teams provisioning pick a target instead of typing a GUID (#982)

---

## [0.147.7] - 2026-09-01

### Fixed

- mask what the turn already knows, even when this pass detects nothing (#981)

---

## [0.147.6] - 2026-09-01

### Changed

- cache C1 results per turn — and stop retrying a dead sidecar (#979)

### Fixed

- latch the C1 degrade per turn, not per text (#980)

---

## [0.147.5] - 2026-09-01

### Fixed

- close the Teams module's silent gaps — chat uninstall, full reset, honest switches (#977)

---

## [0.147.4] - 2026-09-01

### Fixed

- tell the model an upload's privacy facts instead of letting it guess (#976)

---

## [0.147.3] - 2026-09-01

### Fixed

- give each agent its own name and Steckbrief in its prompt (#975)
- ship the fp32 PII model — the quantized one computes noise on our CPU (#974)

---

## [0.147.2] - 2026-09-01

### Fixed

- bind the PII-detector sidecar dual-stack so Fly can reach it (#973)

---

## [0.147.1] - 2026-08-31

### Fixed

- route each provisioned bot to its own agent (#972)

---

## [0.147.0] - 2026-08-31

### Added

- import CSV and XLSX through one privacy-scanned dataset path (#971)

---

## [0.146.6] - 2026-08-31

### Fixed

- let a provisioned Teams bot answer to the name it was given (#970)

---

## [0.146.5] - 2026-08-31

### Changed

- **web-ui**: rebuild the orchestrator plugin-config editor as a dialog (#968)

### Fixed

- ride out the catalog replication window instead of failing the first run (#969)

---

## [0.146.4] - 2026-08-31

### Fixed

- let Teams reach the per-bot messaging endpoints (#966)

---

## [0.146.3] - 2026-08-31

### Fixed

- stop refusing the group chats Graph itself hands us (#964)

---

## [0.146.2] - 2026-08-31

### Fixed

- refresh the tenant sign-in instead of claiming there is none, and offer a full reset (#962)

---

## [0.146.1] - 2026-08-31

### Fixed

- start a run again after a reset, search the target lists, stop the token display lying (#953)

---

## [0.146.0] - 2026-08-30

### Added

- pick an install target from a list, and reset a failed provisioning run (#951)

---

## [0.145.0] - 2026-08-29

### Added

- install a provisioned agent into a group chat, not just a team (#950)

---

## [0.144.0] - 2026-08-29

### Added

- publish agent app packages through a one-time tenant sign-in (#949)

---

## [0.143.0] - 2026-08-28

### Added

- show what Teams provisioning is doing between two chain states (#939)

---

## [0.142.4] - 2026-08-28

### Fixed

- promote-release could not tell gh which repository to publish (#948)

---

## [0.142.3] - 2026-08-28

### Fixed

- the desktop shell tells the user what is happening (#946)
- the desktop shutdown path stops lying during an update (#944)

---

## [0.142.2] - 2026-08-28

### Fixed

- promote a release to latest only once its artifacts exist (#943)
- tell a spawn failure apart from a failed npm install (#945)

---

## [0.142.1] - 2026-08-28

### Fixed

- PATH augmentation misses ~/.local/node/bin for CLI install (#941)

---

## [0.142.0] - 2026-08-28

### Added

- the full persona designer on the agent's own identity page (#940)

---

## [0.141.0] - 2026-08-28

### Added

- agents own their identity, decoupled from the Agent Builder (#923)
- persist team bindings per (agent, team) and show teams by name (#919)

---

## [0.140.3] - 2026-08-28

### Fixed

- qualify the Azure bot handle, and stop retrying a taken one (#922)
- **web-ui**: render localized setup-field labels in the plugin config drawer (#917)

---

## [0.140.2] - 2026-08-28

### Fixed

- persist the Entra app id the moment the registration exists (#920)

---

## [0.140.1] - 2026-08-28

### Fixed

- **#911**: runtime-readiness banner now points to the actual LLM access page (#913)

---

## [0.140.0] - 2026-08-28

### Added

- write the teams_bots entry automatically after provisioning (#912)

---

## [0.139.1] - 2026-08-27

### Fixed

- sub-agent memory tool writes through the scoped store (#908)
- **#906**: desktop kernel PATH augmentation now checks ~/.local/bin (#907)

---

## [0.139.0] - 2026-08-27

### Added

- enable team uninstall for provisioned agent identities (#905)
- make the context-memory ACL switchable from the operator UI (#903)

---

## [0.138.2] - 2026-08-27

### Fixed

- **#887**: billing-posture badge no longer reads as a second status (#902)

---

## [0.138.1] - 2026-08-27

### Fixed

- **#886**: dashboard onboarding step 3 shows a result, not a stale CTA, when done (#901)

---

## [0.138.0] - 2026-08-27

### Added

- operator UI for Teams agent identities + end-to-end smoke (#896)

---

## [0.137.5] - 2026-08-27

### Fixed

- **#889**: dashboard onboarding step 1 links to both API-key and subscription paths (#895)

---

## [0.137.4] - 2026-08-27

### Fixed

- **#884**: plugin Hub stops counting a plugin ready with no verified LLM credential (#894)

---

## [0.137.3] - 2026-08-27

### Fixed

- **#890**: desktop first-run wizard offers a subscription path, not just API key (#893)

---

## [0.137.2] - 2026-08-27

### Fixed

- **#883**: write real version into desktop package before packaging (#892)

---

## [0.137.1] - 2026-08-27

### Fixed

- **#882**: augment kernel PATH so npm-based CLI install/builder work on desktop (#891)

---

## [0.137.0] - 2026-08-27

### Added

- chat-context memory ACL — per-team/channel/user agent memory with fail-closed scoping (#881)

---

## [0.136.2] - 2026-08-26

### Fixed

- accept the Teams app-package template on plugin ingest (#880)

---

## [0.136.1] - 2026-08-26

### Fixed

- Fresh-Check-Button nur bei echtem Recall, nicht beim Chat-Tail (#878)

---

## [0.136.0] - 2026-08-26

### Added

- agent factory — Teams identity provisioning via teamsProvisioner@1 (#877)

---

## [0.135.0] - 2026-08-25

### Added

- per-agent plugin & MCP grant assignment (operator UI + endpoints) (#876)

---

## [0.134.3] - 2026-08-25

### Fixed

- teams_conversation_refs migration was orphaned — move to KG-neon series as 0031 with per-bot key (#875)

---

## [0.134.2] - 2026-08-25

### Fixed

- gate verifier badge on real checked claims + memoryUsed signal for Fresh Check (#859)

---

## [0.134.1] - 2026-08-25

### Fixed

- facilitation lens must read the verdict from ctx.steps.moderate, not ctx.stepResult (#330 follow-up) (#858)

---

## [0.134.0] - 2026-08-25

### Added

- interim results table per DoD point in the facilitation details modal (#330 follow-up) (#857)

---

## [0.133.0] - 2026-08-24

### Added

- facilitation details modal; hide the panel when nothing runs (#330 follow-up) (#856)

---

## [0.132.0] - 2026-08-24

### Added

- readable facilitation cards and tick nudge discipline (#330 follow-up) (#855)

---

## [0.131.0] - 2026-08-24

### Added

- admin lens and stop for running facilitations (#330 round 4) (#854)

### Fixed

- **publish**: atomic version allocation — upsert instead of SELECT FOR UPDATE + bare INSERT (fixes #834) (#852)

---

## [0.130.0] - 2026-08-24

### Added

- **channels**: channel directory entries can carry resolved member names (#851)

---

## [0.129.0] - 2026-08-24

### Added

- bot_present opens facilitation eligibility (#330 round 3) (#850)

---

## [0.128.0] - 2026-08-23

### Added

- restart-proof facilitation groundwork (#330 field report) (#841)

---

## [0.127.0] - 2026-08-22

### Added

- cancel Conductor runs straight from the run list (#330 field report) (#840)

---

## [0.126.1] - 2026-08-21

### Fixed

- **install**: derive the install job's terminal state from the activation outcome — errored vs failed, activation_state (fixes #825) (#833)

---

## [0.126.0] - 2026-08-21

### Added

- delete conductor workflows from the library (#836)

### Fixed

- **verifier**: pass enclosing sentence to judge for fragment claims (#831)
- **platform**: provides: grants only after a real provide(), gate replace(), origin-scoped legacy allowlist, refuse bundled-id uploads (fixes #788 #789) (#835)

---

## [0.125.0] - 2026-08-21

### Added

- persist observed-invite index across restarts (0048) (#837)
- timer steps, machine-checkable DoD loops and scoped conversation nudges (#330 C3) (#830)

---

## [0.124.0] - 2026-08-21

### Added

- transcription@1 capability + batch recording ingestion (#584 WS T+I) (#829)

---

## [0.123.0] - 2026-08-21

### Added

- **update**: blocking progress dialog with stepper, visible polling, decoded rollback (#828)

---

## [0.122.0] - 2026-08-21

### Added

- zero-touch facilitator setup — agent provisioning, invite-guarded auto-bind, scoped role assignments (#330 C2a) (#827)

---

## [0.121.0] - 2026-08-21

### Added

- **runtime**: one operator consent for plugin SQL + public-path grants — wizard step, grants panel, in-process re-activation (epic #470 C16, fixes #817) (#824)

---

## [0.120.0] - 2026-08-21

### Added

- **llm**: Sign in with ChatGPT — OAuth device flow (#294) (#823)

---

## [0.119.0] - 2026-08-21

### Added

- knowledge-graph datasets admin UI with paginated list (#532) (#821)
- channel-SDK group-conversation primitives + principal-addressed targeted delivery (#330 Workstream B1) (#822)

---

## [0.118.0] - 2026-08-21

### Added

- pattern-based ephemeral conductor workflows with TTL reaper (#330 Workstream A) (#818)

### Fixed

- **#764, #775**: run workspace package suites in CI; land the role-holders audit row (#820)

---

## [0.117.1] - 2026-08-21

### Fixed

- run the declared ledger handoff before core's pre-activate migrations (#470 C15) (#815)

---

## [0.117.0] - 2026-08-21

### Added

- **admin**: runtime install of subscription CLIs from the admin UI (#816)

### Changed

- **auth**: drop the two static public-path exemptions of the extracted subsystem (epic #470 C12) (#807)

---

## [0.116.0] - 2026-08-21

### Added

- **platform**: plugin migration handoff with schema witnesses + ctx.sql.seedLedger (epic #470 C11) (#806)

### Changed

- **core**: delete the Dev Platform — now byte5ai/idaria-dev-platform (epic #470 C10) (#804)

---

## [0.115.3] - 2026-08-21

### Fixed

- **#603**: native required on upload-covered fields blocked the submit silently (#812)

---

## [0.115.2] - 2026-08-21

### Fixed

- **#603**: the install wizard's json_file upload was wired to nothing (#811)

---

## [0.115.1] - 2026-08-21

### Fixed

- fresh installs died at first boot — supervisor never passed CREDENTIAL_KEYCHAIN_KEY (#810)

---

## [0.115.0] - 2026-08-20

### Added

- close the field-test gap list — localized descriptions, visible connection verdicts, error classes, app menu, subscription notice (#809)

---

## [0.114.0] - 2026-08-20

### Added

- **platform**: optional_requires, core migrations at boot, pluginUi nav (epic #470 C9; fixes #795 #796 #798) (#802)

### Fixed

- **platform**: bundled plugins reach graphPool through the C7 SQL gate (#794) (#801)

---

## [0.113.1] - 2026-08-20

### Fixed

- four defects found retesting the packaged Intel app against the field-test report (#800)

---

## [0.113.0] - 2026-08-20

### Added

- **platform**: permissions.sql gate for graphPool + shared advisory-locked plugin migrations (epic #470 C7/G4) (#787)

### Fixed

- **#470**: make the C8 plugin-UI host actually work — same-origin frame, scoped ids, emitted CSS (C8b) (#793)
- **install**: report a failed activation as errored, not active (#470 P5) (#799)

---

## [0.112.0] - 2026-08-20

### Added

- **#778**: wire #577 skill-promotion route + #578 credential-asks mount (W1) (#792)
- **platform**: plugin route auth modes + route-local raw body slot (epic #470 C6) (#791)

---

## [0.111.0] - 2026-08-20

### Added

- **platform**: operator-consented plugin public-path grants with terminating early mount (epic #470 C4/H1) (#782)

---

## [0.110.0] - 2026-08-20

### Added

- **#470**: grant-gate ctx.services.get and cut plugin-api 1.0.0 (C2b) (#783)
- **#470**: plugin UI — generated Tailwind subset, static SPA serving, ingest gate (C8) (#784)
- **#581**: publish sharing via GrantStore — read=use, write=redeploy/rollback (P3) (#790)

---

## [0.109.0] - 2026-08-20

### Added

- **#581**: publish/publish_rollback native tools behind sandbox_publish_enabled (P2) (#786)
- **#581**: publish primitive P1 — version store + Docker runtime + origin-isolating gateway (#785)
- **plugin-api**: golden .d.ts API snapshot test (epic #470 C1) (#780)

---

## [0.108.0] - 2026-08-20

### Added

- **#576**: durable per-scope sandbox — P3 scope durability + RO-layer content hash + reaper (#779)

### Fixed

- **verifier**: check Odoo record existence for anchored soft claims (#781)

---

## [0.107.0] - 2026-08-20

### Added

- **#576**: durable per-scope sandbox — P2 execute tool + command-policy gate (#777)
- **#576**: durable per-scope sandbox — P1 interface + Docker backend (#776)
- **#578**: keychain-asks — request, owner-approval, grant (phase 3/4) (#774)

---

## [0.106.0] - 2026-08-20

### Added

- **#578**: credential broker — the egress-stamping layer (phase 2/4) (#772)
- **#578**: credential keychain data model + store (phase 1/4) (#769)
- **#577**: sharing via GrantStore + admin-gated promotion + cron write-guard (P3) (#771)

---

## [0.105.0] - 2026-08-20

### Added

- provenance verification surface — verify API, signed export, offline verifier (#761) (#773)
- **#577**: scope-ordered skill resolution with shadowing (P2) (#768)
- **#577**: skill ownership + lifecycle model (P1) (#767)
- tamper-evident receipt chain with signed checkpoints (#758) (#770)

---

## [0.104.0] - 2026-08-20

### Added

- privacy shield operator deny-lists, miss queue, idnum, eval gate (#760) (#766)
- conductor run cancellation + strict approvals + baton audit (#759) (#765)

---

## [0.103.0] - 2026-08-20

### Added

- persist per-turn privacy receipts with operator API (#757) (#763)

---

## [0.102.0] - 2026-08-20

### Added

- **i18n**: sweep the remaining #687 translate-category literals (#762)
- **i18n**: sweep the I6 toLocaleString tail (#687) (#756)

---

## [0.101.0] - 2026-08-20

### Added

- **i18n**: resolve #687 tagline and roadmap-stamp product questions (#755)

---

## [0.100.0] - 2026-08-20

### Added

- **ci**: deterministic Odoo fixture + full verified/contradicted coverage (#753)
- **#343**: adopt Lume icon + state-as-glyph specs (additive, gate-ready) (#725)

---

## [0.99.0] - 2026-08-20

### Added

- **#749**: make a failing security screener visible (#750)

---

## [0.98.4] - 2026-08-20

### Fixed

- **#687**: triage the I3 literal tail — 21 sites, 7 files on the ratchet (#751)

---

## [0.98.3] - 2026-08-20

### Fixed

- **ci**: the decoupling ratchet was timing out before it ran (#752)

---

## [0.98.2] - 2026-08-19

### Fixed

- **#687**: measure i18n literals with an AST scan, sweep ListView (#747)

---

## [0.98.1] - 2026-08-19

### Fixed

- drop temperature for models that reject it (screener was fail-open) (#748)

---

## [0.98.0] - 2026-08-19

### Added

- **#498**: adversarial injection/manipulation eval suite (#730)

---

## [0.97.0] - 2026-08-19

### Added

- **#580**: shell-normalizing command policy + honest-inert enforcement seam (#736)

---

## [0.96.1] - 2026-08-19

### Fixed

- **#727**: mask ISO-8601 dates as dates, not phone numbers (#744)

---

## [0.96.0] - 2026-08-19

### Added

- **#575**: sharedOnly recall — a restricted room keeps what it may have (#745)

---

## [0.95.1] - 2026-08-19

### Fixed

- **#326**: render masked columns on the canvas dataset-publish path (#743)

---

## [0.95.0] - 2026-08-19

### Added

- **#575**: a restricted room narrows its recall instead of losing it (#742)

---

## [0.94.0] - 2026-08-19

### Added

- **#575**: read outbound hosts as an allow-list, behind a flag (#741)

---

## [0.93.0] - 2026-08-19

### Added

- **#575**: a room can forbid an outbound host (#740)

---

## [0.92.0] - 2026-08-18

### Added

- **#575**: prohibitions — one participant's veto binds the whole room (#739)
- **#575**: bind an attachment handle to the room that minted it (#738)

---

## [0.91.0] - 2026-08-18

### Added

- **#575**: durable audience-floor grants + an operator surface for them (#737)

---

## [0.90.1] - 2026-08-18

### Fixed

- **channel-sdk**: keep NO_REPLY suppressible after the Art. 50 disclosure fold (#735)

---

## [0.90.0] - 2026-08-18

### Added

- **#575**: let a deployment switch the audience floor on (#734)
- **#575**: wire the audience floor's handle-resolution guard (#733)

---

## [0.89.0] - 2026-08-18

### Added

- **#575**: wire the audience floor's context-recall guard (#732)

---

## [0.88.0] - 2026-08-18

### Added

- **#575**: wire the audience floor's egress guard into tool dispatch (#731)

---

## [0.87.0] - 2026-08-18

### Added

- **#575**: the audience floor and capability grants (phase 2) (#729)

---

## [0.86.0] - 2026-08-18

### Added

- **#333**: role sources + pluggable role→holder resolution (phases 2 and 3) (#726)

---

## [0.85.0] - 2026-08-17

### Added

- **#333**: Principal — the platform's typed answer to "who is this?" (phase 1) (#724)

---

## [0.84.0] - 2026-08-17

### Added

- **#579**: org security postures + provenance-labelled inbound scree… (#681)

---

## [0.83.0] - 2026-08-17

### Added

- **#575**: unsharedConversationScope — a channel turn never lands in a shared scope (#714)

---

## [0.82.0] - 2026-08-17

### Added

- **#575**: ScopeId, and directLineSticky drops both denylists (#713)

---

## [0.81.2] - 2026-08-16

### Fixed

- **#709**: anchor the resume/reaper test on the store's own clock (#710)

---

## [0.81.1] - 2026-08-16

### Fixed

- **#707**: route the remaining test servers through a loopback listen helper (#708)

---

## [0.81.0] - 2026-08-15

### Added

- **issue-545**: cache mcp tool lists (#702)

---

## [0.80.0] - 2026-08-14

### Added

- **#700**: serve MRTR to 2026-07-28 clients on the public MCP endpoint (#704)

---

## [0.79.3] - 2026-08-14

### Fixed

- bind test servers to the IPv4 loopback they dial (#703)

---

## [0.79.2] - 2026-08-14

### Fixed

- **#696**: cap the Fly machine-wait at the API limit and roll back what was really replaced (#706)

---

## [0.79.1] - 2026-08-14

### Fixed

- **#696**: thread the Fly lease nonce so the updater stops blocking itself (#705)

---

## [0.79.0] - 2026-08-14

### Added

- **#432**: name the operator's actual Fly apps in the manual update command (#698)

---

## [0.78.0] - 2026-08-14

### Added

- **#562**: read MRTR off the declared 2026-07-28 contract (phase 3) (#699)

---

## [0.77.0] - 2026-08-14

### Added

- **#562**: connect http MCP servers on the v2 client family (phase 2) (#697)

---

## [0.76.0] - 2026-08-14

### Added

- **#562**: serve the loopback MCP server on the v2 SDK family (phase 1) (#695)

### Fixed

- **skills**: surface frontmatter the SKILL.md import silently drops (#690)

---

## [0.75.0] - 2026-08-14

### Added

- **#432**: publish the updater sidecar image, document the Fly path (#693)

---

## [0.74.2] - 2026-08-14

### Fixed

- **#568**: bridge channel turns to per_user MCP tokens via the IdP subject (#691)

---

## [0.74.1] - 2026-08-13

### Fixed

- **#679**: close the structural i18n categories I3-I6 (#688)

---

## [0.74.0] - 2026-08-13

### Added

- **#648**: make the AI-marking posture readable per channel (#686)

---

## [0.73.0] - 2026-08-13

### Added

- **#650**: record model and provider on the persisted run trace (#683)

---

## [0.72.0] - 2026-08-13

### Added

- **#603**: json_file setup fields — upload the key, do not transcribe it (#682)

---

## [0.71.2] - 2026-08-13

### Fixed

- **#641,#667**: give turn errors a correlation handle and stop blaming the middleware (#680)

---

## [0.71.1] - 2026-08-13

### Fixed

- **#601**: translate the flagged German strings and make the i18n gate real (#678)

---

## [0.71.0] - 2026-08-13

### Added

- **#544**: render MRTR input_required on the public MCP endpoint (#677)

---

## [0.70.2] - 2026-08-13

### Fixed

- **#570**: exempt the MRTR sentinel from interning by provenance, not by prefix (#676)
- **ci**: stop source-building better-sqlite3 in the desktop build (#675)

---

## [0.70.1] - 2026-08-13

### Fixed

- **#561**: fence the orphan-sweep metric at the store, not the schedule (#670)

---

## [0.70.0] - 2026-08-13

### Added

- **#602**: localized setup-field labels + store-card setup profile (OM-17/OM-15) (#673)

---

## [0.69.0] - 2026-08-13

### Added

- **#560**: durable Postgres TaskStore + boot resume driver for long-running tools (#663)

---

## [0.68.5] - 2026-08-12

### Fixed

- **#669**: authenticate /api/dev and lift the KG operator surfaces off the dev flag (#674)

---

## [0.68.4] - 2026-08-12

### Fixed

- **#671**: stop the store offering installs the server refuses, and say why a key is unverified (#672)

---

## [0.68.3] - 2026-08-12

### Fixed

- **#665**: stop the KG plugin ending the process-wide pg pool (#668)

---

## [0.68.2] - 2026-08-12

### Fixed

- **#566**: guard the file-scoped test timeout instead of splitting by size (#666)

---

## [0.68.1] - 2026-08-12

### Changed

- **dev-platform**: one-way layering + namespaced config (epic #470 C3) (#557)
- **plugins**: delete the never-provided ctx.devJobs surface (epic #470 C2a) (#555)
- **conductor**: delete the dead dev-job step coupling (epic #470 C5) (#554)

### Fixed

- **#605**: declare the ICU parser, correct the i18n docs, pin test concurrency (#664)

---

## [0.68.0] - 2026-08-12

### Added

- **#567**: admin UI for channel API keys (#608)

---

## [0.67.2] - 2026-08-11

### Fixed

- **#573**: typecheck test/ + scripts/ trees behind a ratchet (#611)

---

## [0.67.1] - 2026-08-11

### Fixed

- **ci**: run *.pg.test.ts suites — middleware job had no postgres ser… (#612)

---

## [0.67.0] - 2026-08-11

### Added

- **channel-sdk**: channel-agnostic AI-disclosure carrier in outgoing… (#661)

---

## [0.66.0] - 2026-08-11

### Added

- **ci**: golden-set regression eval for LLM verifier behaviour (#129) (#640)

---

## [0.65.0] - 2026-08-11

### Added

- **office**: deterministic OOXML provenance metadata in .docx/.xlsx … (#656)
- **channel-api**: AI-Act Art. 50 provenance marker in public chat-API and MCP envelope (#647) (#660)

---

## [0.64.0] - 2026-08-11

### Added

- **diagrams**: stamp AI-Act provenance iTXt chunk into rendered diagram PNGs (#646) (#657)

---

## [0.63.0] - 2026-08-10

### Added

- **privacy-guard**: locale-aware C0 prompt-PII patterns for es/fr/nl (#482) (#614)

---

## [0.62.1] - 2026-08-09

### Fixed

- **deps**: bump nanoid to 3.3.18 (GHSA-2v37-7h3g-55p8) (#627)

---

## [0.62.0] - 2026-08-09

### Added

- **web-ui**: migrate drifted buttons to canonical Button + add raw-<button> lint gate (#290) (#616)

---

## [0.61.0] - 2026-08-07

### Added

- OM-09 in-product help — localized error help catalogue (#621)

### Changed

- **mcp**: give pooled connections an explicit lifetime (#563) (#622)

---

## [0.60.0] - 2026-08-07

### Added

- **privacy**: account MCP structured output in the turn receipt (#569) (#624)

---

## [0.59.2] - 2026-08-07

### Fixed

- **web-ui**: override js-yaml to ^4.3.1 (GHSA-5p4m-2wfm-xmqj) (#623)

---

## [0.59.1] - 2026-08-06

### Fixed

- **web-ui**: route chat stream writes by session id (#617) (#620)

---

## [0.59.0] - 2026-08-05

### Added

- **chat**: surface background streams as per-tab status dots (#409)

### Changed

- **read-me**: docs: hoist Prerequisites and Quickstart above the 2-minute pitch (#597)

---

## [0.58.3] - 2026-08-04

### Fixed

- **plugins**: bound the setup-field match, not the worker's birth (#607) (#609)

---

## [0.58.2] - 2026-08-03

### Fixed

- accept {n,} patterns and localize setup-field hints (#606)

---

## [0.58.1] - 2026-08-03

### Fixed

- honest status reporting, routines crash, and setup-field safety (#599)

---

## [0.58.0] - 2026-07-31

### Added

- **desktop**: build and ship a macOS Intel (x64) installer (#574)

---

## [0.57.1] - 2026-07-31

### Fixed

- **desktop**: macOS installer ships an unopenable, unsigned app bundle (#558)

---

## [0.57.0] - 2026-07-31

### Added

- **plugins**: allow .sql in packages + make the 8 migrators concurrency-safe (#552)
- **channel-api**: public API channel with server-to-server API keys + scopes (#438, #439) (#549)
- **embeddings**: pluggable embedding provider with a live switch and a model/dimension safety gate (#440) (#537)
- **platform**: plugin-contributed navigation (phase 1 of Dev Platform extraction) (#536)
- **direct-line**: sticky multi-turn mode for Direct Line (#445) (#535)
- **conductor**: add inbound/outbound webhooks (#437) (#534)
- **issues**: attach sanitized diagnostics excerpt to issues (#433) (#486)
- **knowledge-graph**: structured dataset ingestion via CSV import (#533)
- **builder**: decompose health score into seven context-quality criteria (#499) (#522)
- **dev-platform**: epic #470 implementation — W0–W5 (job spine, isolation, Fly/webhooks/budget, hardening) (#485)
- **scripts**: spec-driven wave workflows + W0 unit manifest (epic #470) (#476)
- issue-adapt workflow pair — research-first adaptation of external toolset features (#480)
- **conductor**: workflow-template library — bundled catalog, slot mapping, guided instantiation (#429) (#479)
- **scripts**: add checklist reconciliation to the issue-triage workflow (#467)
- **mcp**: MCP as a first-class capability across Orchestrator/Sub-Agent/Skill/Plugin + Control Center (epic #459) (#464)

### Changed

- **470**: Dev Platform → installable plugin in its own repo — plan + implementation (#539)

### Fixed

- **ci**: auto-release never detects feat/fix once the log exceeds the pipe buffer (#556)
- **channel-api**: drop dev-platform cross-references from API-key comments (#553)
- **plugins**: reject path traversal in manifest identity before the install rm (#548)
- **dev-platform**: wire the runner image into the middleware's job policy + delete jobs (#529)
- MCP OAuth callback 401 + per-user token key mismatch (#531)
- **dev-platform**: wire GitHub-App onboarding + device-flow into the composition root (#497)
- **dev-platform**: make the local docker-compose deploy actually run a job (#496)
- **orchestrator**: gate unauthenticated plugin tools from the orchestrator's tool surface (#474) (#528)
- honest done-vs-error reporting on committed tools + routine retry reconciliation (#506) (#527)
- **orchestrator**: embed image attachments as vision input (#525)
- **builder**: synthesize manifest capabilities per tool (#507) (#523)
- **ci**: grant id-token: write to release.yml's edge-images job (#514)
- **scripts**: issue-loop follow-ups from the first live run (#475)
- **routines**: hot-enable on LLM key save — resolve chat agent live per run (#483)
- **web-ui**: humanize provider errors across chat surfaces (#403) (#472)
- **mcp**: store registry bearer tokens in the vault, not the DB row (#463) (#466)

---

## [0.56.0] - 2026-07-06

### Added

- **skills**: add skill verdict system (issue #436, OpenClaw/SkillSpector eval) (#452)

---

## [0.55.3] - 2026-07-06

### Fixed

- **release**: drop the PR-based docs/CHANGELOG.md auto-sync entirely (#451)
- **web-ui**: make session-warning "Relogin now" actually re-login (#412) (#449)

---

## [0.55.2] - 2026-07-06

### Fixed

- **web-ui**: replace hardcoded German UI strings with next-intl translations (#447)
- close #332 gaps — agentId, Direct Line privacy masking, standing L3 obligation, web-ui render (#446)

---

## [0.55.1] - 2026-07-06

### Fixed

- **release**: isolate the changelog PR job from image/desktop publishing (#444)

---

## [0.55.0] - 2026-07-06

### ⚠ BREAKING CHANGES

- **release**: automate a categorized changelog for every release (#443)

### Added

- **release**: automate a categorized changelog for every release (#443)

---

## [0.54.0] - 2026-07-06

### Added

- **web-ui/chat**: collapsible debug-chat intro banner (#428)

---

## [0.53.0] - 2026-07-06

### Added

- **web-ui**: restore Days One face for the idaria wordmark (#427)

---

## [0.52.3] - 2026-07-06

### Fixed

- **channels**: rebind inbound route handler on hot-reinstall (#395) (#407)

---

## [0.52.2] - 2026-07-06

### Changed

- move Orchestrators/Conductor into Admin cluster, enlarge chevron (#424)

### Fixed

- **web-ui**: stop chat auto-scroll from yanking user back to bottom (#404) (#425)

---

## [0.52.1] - 2026-07-06

### Fixed

- **web-ui**: allow changing or removing an LLM provider's API key (#402) (#423)

---

## [0.52.0] - 2026-07-03

### Added

- **builder**: wire type:oauth UI + gate provider/scopes
- **builder**: add oauth_providers descriptor + type:oauth wiring for AgentSpec (#371)

---

## [0.51.0] - 2026-07-03

### Added

- **skills**: skill lifecycle — import, edit, safety guard, multi-source adapters, bundles, and direct-answer persona skills (#411)

---

## [0.50.1] - 2026-07-03

### Fixed

- **store**: portal install drawer above global header

---

## [0.50.0] - 2026-07-02

### Added

- **orchestrator**: per-Agent LLM model selection

### Fixed

- **orchestrator**: address per-Agent model selection review

---

## [0.49.0] - 2026-07-02

### Added

- **ui-prefs**: persist Lume palette/appearance server-side per user (#287)

### Fixed

- **ui-prefs**: avoid 401 bounce; clear prefs cookie on logout

---

## [0.48.0] - 2026-07-01

### Added

- **store**: dynamic post-install setup options for plugin fields (#393)

---

## [0.47.0] - 2026-07-01

### Added

- **conductor**: guided designer UX — dropdowns + builders replace raw ISO/cron/JSON inputs (#398)

---

## [0.46.1] - 2026-06-30

### Fixed

- **ui**: update table rendering behavior (#366)

---

## [0.46.0] - 2026-06-30

### Added

- **conductor**: approval-card reminder contract + holder-authorized await resolution (#394)

---

## [0.45.0] - 2026-06-30

### Added

- **conductor**: principalRef identity-bridge for channel-binding delivery (P2a) (#389)

---

## [0.44.0] - 2026-06-30

### Added

- idaria Conductor — deterministic workflow engine (Spec 005, US1–US9 + waves 1–6 + channel event-emit) (#388)

---

## [0.43.1] - 2026-06-29

### Fixed

- implement pr feedback
- **ui**: update dropdown font + bg color

---

## [0.43.0] - 2026-06-29

### Added

- **platform**: plugin egress primitives — ctx.net (raw TCP) + $config.* in network.outbound (#370)

---

## [0.42.0] - 2026-06-29

### Added

- implement pr feedback

### Fixed

- **auth**: redirect /login to dashboard if already logged in

---

## [0.41.0] - 2026-06-24

### Added

- **#309**: run agents on LLM subscriptions via the official CLIs (#367)

---

## [0.40.0] - 2026-06-24

### Added

- in-app "Create Issue" button (operator GitHub device flow) (#363)

---

## [0.39.0] - 2026-06-23

### Added

- **builder**: run codegen + preview on any configured LLM provider (#297) (#320)

---

## [0.38.0] - 2026-06-22

### Added

- **platform**: declarative kernel OAuth broker (descriptor engine) — spec 005 core (#325)

---

## [0.37.3] - 2026-06-22

### Fixed

- **web-ui**: lowercase the idaria brand name in user-facing text (#359)

---

## [0.37.2] - 2026-06-22

### Fixed

- **desktop**: rename wizard bridge const to avoid global name collision (#358)

---

## [0.37.1] - 2026-06-22

### Fixed

- **desktop**: bundle preload so the onboarding wizard works (+ install verbosity) (#357)

---

## [0.37.0] - 2026-06-22

### Added

- **desktop**: native one-click installer with bundled PostgreSQL 17 + pgvector (macOS/Linux/Windows) (#355)

---

## [0.36.0] - 2026-06-19

### Added

- **desktop**: native one-click installer (Electron + embedded PGlite) + signing CI (#341)

---

## [0.35.1] - 2026-06-19

### Fixed

- **ci**: publish versioned + latest images on auto-release (#340)

---

## [0.35.0] - 2026-06-19

### Added

- minimal-core onboarding stack (prebuilt images + opt-in overlays) (#339)

---

## [0.34.0] - 2026-06-18

### Added

- **orchestrator**: agent transparency + Direct Line + forced delegation (#332) (#335)

---

## [0.33.2] - 2026-06-18

### Fixed

- **builder**: persist preview test-credentials on apply + host-backed preview ctx.llm (#334)

---

## [0.33.1] - 2026-06-18

### Fixed

- **builder**: provide ctx.jobs + ctx.status stubs in preview harness (#328)

---

## [0.33.0] - 2026-06-17

### Added

- **privacy-guard**: render V4 results as a structured, guard-flagged canvas table (#324)

---

## [0.32.0] - 2026-06-17

### Added

- **llm**: contract-only SDK-free core + wire-format adapter packages (#298) (#323)

---

## [0.31.0] - 2026-06-16

### Added

- **kg**: automatic self-curation — durable coverage grows + duplicates auto-merge (#322)

---

## [0.30.0] - 2026-06-16

### Added

- **platform**: runtime credentials + flow toolkit + plugin status (spec 004) (#318)

---

## [0.29.0] - 2026-06-16

### Added

- Lumens (Live Interactivity) 1.1 — canvas-core + Tier-2 producer (server) (#315)

---

## [0.28.0] - 2026-06-16

### Added

- **orchestrator**: durable long-term knowledge tier + auto-promotion (#317)

---

## [0.27.1] - 2026-06-16

### Fixed

- **web-ui**: widen markdown table cell spacing to Lume density (#316)

---

## [0.27.0] - 2026-06-15

### Added

- **orchestrator-extras**: relevance-gate + LLM-agnostic judge for cross-session recall (#310)

---

## [0.26.0] - 2026-06-15

### Added

- **llm-provider**: support keyless local providers (e.g. Ollama) (#308)

---

## [0.25.2] - 2026-06-15

### Fixed

- **ui-orchestrator**: canvas composition uses model classes + mirror provider keys (fixes stuck "Working on it…") (#307)

---

## [0.25.1] - 2026-06-15

### Fixed

- **llm**: register provider plugins on hot-install, not just at boot (#306)

---

## [0.25.0] - 2026-06-15

### Added

- **install**: multiline setup fields for string/secret values (#305)

---

## [0.24.1] - 2026-06-15

### Fixed

- **llm**: preserve server tools through the provider seam (live 400 hotfix) (#304)

---

## [0.24.0] - 2026-06-15

### Added

- **pairing**: friction-free idaria UI ↔ host pairing — server side (#293) (#303)

---

## [0.23.0] - 2026-06-15

### Added

- **admin**: data-driven provider compliance flags (requiresAvvDisclosure/euHosted) (#302)

---

## [0.22.0] - 2026-06-15

### Added

- **llm**: everything-is-a-plugin — pluggable provider seam + empty core (Anthropic/OpenAI/Mistral/MiniMax plugins) (#300)

---

## [0.21.0] - 2026-06-14

### Added

- **llm**: Mistral as a first-class admin-selectable provider (#299)

---

## [0.20.0] - 2026-06-14

### Added

- **llm**: pluggable LLM provider — OpenAI (GPT-5.x) as admin-selectable provider (#292)

---

## [0.19.0] - 2026-06-14

### Added

- **canvas**: publish privacy-shield datasets — canvas_publish_rows accepts datasetId

### Fixed

- **canvas**: carry the sentinel sink through the STREAMING turn scope too
- **canvas**: carry the sentinel sink into the turn scope — the tap never fired
- **canvas**: tap raw sentinels before privacy interning — guarded servers never rendered

---

## [0.18.0] - 2026-06-12

### Added

- **idaria-ui**: Tier-2 canvas pipeline — skeleton fix, producer tools (rows/charts/choice), typed UI actions, per-user canvas registry (#277)

---

## [0.17.1] - 2026-06-12

### Fixed

- **builder**: resolve Anthropic client per turn so vault-seeded keys reach the Builder (#281)

---

## [0.17.0] - 2026-06-10

### Added

- **builder**: one-click agent export from dashboard cards (#270) (#279)

---

## [0.16.2] - 2026-06-10

### Changed

- **plan-runner**: reuse stored processes + batch plan-step reads, cache overlay (#276)

### Fixed

- **memory**: stop logging expected memory-tool errors as crashes (#278)

---

## [0.16.1] - 2026-06-10

### Fixed

- **builder-preview**: wire ctx.http into the preview runtime (#275)

---

## [0.16.0] - 2026-06-09

### Added

- **ui-orchestrator**: skeleton composition + requirement handoff (#273)

---

## [0.15.0] - 2026-06-09

### Added

- **ui-channel**: thread localOperations + turn action into metadata (#272)

---

## [0.14.0] - 2026-06-08

### Added

- **admin**: de-duplicate per-plugin settings out of the .env admin page (#265)

---

## [0.13.2] - 2026-06-08

### Fixed

- **agent-builder**: propagate runtime agent installs to fallback even when boot was chat-disabled (#266)

---

## [0.13.1] - 2026-06-08

### Fixed

- **orchestrator**: forward modelRouting to per-Agent orchestrators (#263)

---

## [0.13.0] - 2026-06-08

### Added

- **chat**: show the Haiku-triage decision inline in the turn card (#261)

---

## [0.12.1] - 2026-06-08

### Fixed

- **web-ui**: dismiss stream toasts visually + explicit abort with confirm (#260)

---

## [0.12.0] - 2026-06-08

### Added

- **admin**: .env-based settings overview with live auto-apply + model-routing env wiring (#259)

---

## [0.11.1] - 2026-06-07

### Fixed

- **web-ui**: usage dashboard 404 + show per-turn model & tokens in chat (#258)

---

## [0.11.0] - 2026-06-07

### Added

- **plugins**: auto-author self-extension + standalone-plugin SDK (#255)

---

## [0.10.0] - 2026-06-07

### Added

- LLM cost telemetry, dashboard & per-turn Sonnet/Opus routing (#253)

---

## [0.9.0] - 2026-06-07

### Added

- **routines**: cold-start delivery-target model for proactive 1:1 outreach (#252)

---

## [0.8.2] - 2026-06-07

### Fixed

- **middleware**: propagate runtime plugin (de)activation to per-Agent orchestrators (#257)

---

## [0.8.1] - 2026-06-07

### Fixed

- **dynamic-runtime**: late-resolve vault-armed Anthropic client for sub-agents (#256)

---

## [0.8.0] - 2026-06-07

### Added

- **plugins**: operator-gated, non-escalating plugin self-extension (#254)

---

## [0.7.0] - 2026-06-07

### Added

- **plan-runner**: GC semantically-duplicate plans on materialise (#241)

---

## [0.6.1] - 2026-06-06

### Fixed

- **orchestrator**: raise tool-loop cap 25→100 with round-loop guard + best-effort finalize (#240)

---

## [0.6.0] - 2026-06-06

### Added

- **orchestrator**: live mid-turn steering of a running chat turn (#239)

---

## [0.5.2] - 2026-06-06

### Fixed

- **orchestrator**: raise tool-loop cap 12→25 with floor on stale configs (#237)

---

## [0.5.1] - 2026-06-06

### Fixed

- **config**: treat empty optional diagram/S3 env vars as unset, not a boot-crash (#238)

---

## [0.5.0] - 2026-06-06

### Added

- **ui-orchestrator**: Tier-2 surface synthesis in canvasChatAgent (PR-9b-1) (#235)

---

## [0.4.0] - 2026-06-06

### Added

- **builder**: codegen/build/runtime observability tools for the Builder agent (#227) (#236)

---

## [0.3.8] - 2026-06-05

### Fixed

- **middleware**: arm host-LLM plugins on vault key-entry so plan-runner works on fresh installs (#234)

---

## [0.3.7] - 2026-06-05

### Fixed

- **builder**: author plugins from spec.author, not hardcoded "byte5 GmbH" (#225) (#233)

---

## [0.3.6] - 2026-06-05

### Fixed

- **builder**: prevent message loss when toggling simple/extended view (#224) (#231)

---

## [0.3.5] - 2026-06-05

### Fixed

- **web-ui**: install drawer overlays render above global header (#232)

---

## [0.3.4] - 2026-06-05

### Fixed

- **web-ui**: survive stale/foreign chat-session shapes instead of a blank crash (#230)

---

## [0.3.3] - 2026-06-05

### Fixed

- **builder**: raise report_platform_issue summary cap 280→500 (#229)

---

## [0.3.2] - 2026-06-05

### Fixed

- **orchestrator**: boot gracefully without ANTHROPIC_API_KEY (Setup-Wizard key entry) (#228)

---

## [0.3.1] - 2026-06-05

### Fixed

- **knowledge-graph**: survive first-boot Postgres race instead of crash-looping (#226)

---

## [0.3.0] - 2026-06-05

### Added

- **builder**: native core-bug reporting — GitHub App direct-create + UI (#223)

---

## [0.2.1] - 2026-06-05

### Changed

- **builder**: user-facing 'Veröffentlichen' → 'Bereitstellen' (i18n de, redo of #208) (#217)

### Fixed

- **ci**: set git identity before annotated release tag (#218)
- **builder**: ctx.memory in preview runtime, accessor permission lint, and setup_fields rename (#207)

---

## [0.2.0] — 2026-06-05

Second public release of idaria — *An Agentic OS*. 155 commits since v0.1.0.
Headline work: a multi-orchestrator runtime, the idaria UI canvas channel with a
WebSocket transport, a plugin store with remote registries, a major builder
upgrade (persona / quality / audit), the answer verifier, operator-owned Privacy
Mode, and headless Office generation. Pre-1.0: schemas and internal surfaces may
still change between minor versions.

### Added

- **Multi-orchestrator runtime** (US1–US9): run multiple orchestrators with
  strict per-orchestrator memory + Knowledge-Graph isolation, per-channel
  `dispatch_service` routing, and per-binding agent routing with `channelType`
  autodiscovery.
- **idaria UI canvas channel**: an additive canvas interface surface on the
  channel SDK, a WebSocket transport for channel plugins (handshake + turn +
  surface fan-out), canvas sentinel parsers with a canvas-output gate, and
  skeleton `ui-channel` / `ui-orchestrator` plugins.
- **Plugin store (MVP)**: admin-managed remote registries, remote install with
  `depends_on` chaining, and update detection with store-card update prompts.
- **Builder upgrades**: service-type auto-discovery for integration-backed
  agents, preview that reads through to the live `ServiceRegistry`, persona
  templates + gallery (6 archetypes), a quality-score engine + panel, a
  live compiled system-prompt preview, culture presets (6 industry overlays),
  an audit-log backend + timeline UI, a `read_slot` tool, and plan-as-data
  foundations.
- **Answer verifier**: tool-output postcondition validation with retry,
  citation enforcement for Knowledge-Graph-grounded answers, and
  confidence-gated re-sampling on borderline verdicts.
- **Privacy**: operator-owned per-plugin Privacy Mode and stable-id
  tokenization for the privacy-guard proxy.
- **Headless Office**: deterministic `.xlsx` / `.docx` generation with
  multi-channel delivery.
- **Cross-session memory**: a Knowledge-Graph recall probe for plans, processes
  and team insights, with relevance-filtered cross-session plan recall.
- **Knowledge-Graph ACL + curated-memory** system.
- **Setup wizard collects the LLM key** (OB-61): the Anthropic API key is now
  gathered through the first-user setup wizard and stored encrypted in the
  per-plugin vault — `ANTHROPIC_API_KEY` in the environment is no longer
  required.
- **plugin-api**: structured-output + `writeCapabilities` contract, and
  `EntityRef.op` widened to `'read' | 'write'`.
- Localized third-party setup guides (`setup.guide`).
- Architecture Decision Records under `docs/adr`.
- Native issue-reporting + workaround-tracking for the agent builder.
  When the builder hits a platform-side failure (forbidden-import
  gate on valid code, codegen-internal error, core-stack-frame
  crash, admin-route schema violation), it now offers the operator
  a smart card with three options: report + workaround, report +
  pause, or skip. Reports go through a browser-submit flow against
  `byte5ai/idaria` so the operator owns the GitHub attribution; the
  middleware never sees a PAT in v1. A 64 KB sanitizer strips
  AWS keys / GitHub PATs / Slack tokens / IBANs / emails / internal
  URLs before the operator confirms. Per-operator rate limit of 3
  platform reports per 24 h, deduplication via a stable
  fingerprint hash + GitHub search, ETag-aware status cache with
  rate-limit backoff, pause-on-issue with operator-triggered
  resume. Workaround lifecycle state survives re-installs in the
  new `agent_workaround_state` table; identity (issue ref +
  fingerprint + summary) lives on the spec so the manifest carries
  it through to installed agents.
- RFC `docs/cross-channel-memory.md` proposing two new core capabilities,
  `platformIdentity@1` and `crossChannelConversationMemory@1`, plus four
  provider plugins (Neon + in-memory siblings per capability). Driven by
  the idaria-ui Tier-2 orchestrator's hard dependency on
  `crossChannelConversationMemory@1` and the "Telegram → desktop"
  continuity scenario. Additive against `harness-channel-sdk`: the
  existing `ConversationHistoryStore` contract stays unchanged; a new
  `DurableConversationHistoryStore` adapter bridges to the capability
  and falls back to in-memory behavior when the capability is not
  installed. The RFC also specifies a small additive extension to
  `TurnContextValue` in `harness-orchestrator` (`tenantId?`,
  `originatorUserRef?`, `originatorUserId?`, `canvasSessionId?`),
  which lands with PR 4 and absorbs the Phase-12 `tenantId` work from
  `docs/middleware-agent-handoff.md`. The RFC went through three
  Codex-style review rounds before landing: service-registry-key form,
  `TurnContextValue` field availability, the dual `ConversationTurn`
  shape in the SDK, misuse of `ctx.notifications` as an ops/audit
  surface, identity-merge race-safety, outbox idempotency via
  `client_message_id`, structured `CcmAppendError` failure taxonomy,
  audit-event PII minimization plus retention, and the absence of a
  `permissions.routes` manifest key were all fixed against the real
  code in `middleware/packages/` before merge. PR sequence and
  consumer mechanics are spelled out in §15 of the RFC;
  `docs/middleware-agent-handoff.md` §13 gains a Phase 13 roadmap
  entry pointing at the RFC.
- byte5ai engineering-standards applied to the repo
  (`status: applied` in `.github/engineering-standards.yml`):
  - `.hooks/pre-push` blocks direct pushes to `main`/`master` locally.
  - `script/setup` activates the hook and runs the npm bootstrap in one step.
  - AGENTS.md gained a "Git Workflow & Engineering Standards" section.
  - CONTRIBUTING.md documents the pre-push guard and forbids
    `Co-Authored-By:` trailers for AI agents.
  - Server-side branch protection on `main`: pull request required,
    force-push and deletion blocked, all five CI workflow contexts wired
    up as required status checks.
- GitHub Actions re-enabled after the 2026-05-11 outage; first
  post-reactivation runs landed green on the same day.

### Changed

- Public-facing text now brands the product as **idaria** (formerly "Harness").
- Default orchestrator model set to `claude-opus-4-7` (a stale id previously
  caused 404s).
- web-ui: `middleware.ts` renamed to `proxy.ts` for Next.js 16 compatibility.
- `docs/CHANGELOG.md` reformatted to follow the Keep-a-Changelog convention.
  Detailed operational history prior to v0.1.0 is preserved in the git log.
- Replaced the internal `docs/security-migration-plan.md` post-mortem with
  `docs/security-architecture.md`, which describes the generic patterns
  (proxy-over-direct calls, secrets in a vault, scope-locked sub-agent tools)
  without incident-specific identifiers.
- Sanitised `middleware/packages/harness-diagrams` package metadata to remove
  internal hostnames and branding.

### Fixed

- Orchestrator resilience: retry on mid-stream Anthropic `overloaded_error`,
  explicit `maxRetries=5` with turn-failure logging, quarantine of uninstalled
  plugins instead of aborting registry boot, and per-Agent domain tools scoped
  to enabled plugins only.
- Privacy: hardened outbound payloads against lone UTF-16 surrogates; the
  privacy-guard now renders real names instead of apologising, and expands
  "summary + detail" tool results into per-record rows.
- Builder: AST-writes `network.outbound` so integration-backed agents build,
  unblocked non-search plugin specs, scoped plugin ids work end-to-end, and
  new agents emit the `@idaria/agent-*` namespace.
- web-ui: visible session-expiry handling (warning + auto-logout), the plugin
  install drawer is scrollable for long config forms, and the React-Compiler
  warnings were cleared.
- CI pipeline brought back to green after the Actions outage:
  - `actions/setup-node` bumped from `20` to `22` to match
    `middleware/package.json` `engines.node ">=22 <23"`.
  - `schema (migrations on pgvector)` job moved from a stale hardcoded
    list to a glob over five migration domains; coverage went from 9 to
    20 migrations and is now self-updating.
  - `sharp` linux-x64 native binary installed explicitly so the diagram
    test suite can load on CI runners.
  - `middleware/src/index.ts` `prefer-const` false-positive on an
    intentional forward reference suppressed with a documented disable.
- Middleware test suite cleared of stale workshop-vs-public drift: back
  to 2168 passing / 0 failing (7 tests carry `it.skip()` with TODO
  comments documenting root cause — tracked separately for follow-up
  if/when operationally relevant).

---

## [0.1.0] — 2026-05-11

Initial public release of idaria — *An Agentic OS*.

### Added

- Middleware kernel with plugin runtime, capability registry, and
  scope-locked sub-agent tools.
- Web UI (`web-ui/`) for operator onboarding, plugin install via ZIP upload,
  and chat sessions.
- Reference plugins: `harness-diagrams`, `harness-memory`, and the
  `agent-reference-maximum` / `agent-seo-analyst` boilerplates.
- Docker Compose deployment recipe.
- AGENTS.md + four-file documentation set
  (`docs/README.md`, `docs/middleware-agent-handoff.md`,
  `docs/CHANGELOG.md`, `docs/security-architecture.md`).

### Notes

- Licence: MIT.
- The full pre-release development history is preserved in the maintainer's
  internal repository and is not part of the public git history.

[Unreleased]: https://github.com/byte5ai/idaria/compare/v0.316.1...HEAD
[0.316.1]: https://github.com/byte5ai/idaria/compare/v0.316.0...v0.316.1
[0.316.0]: https://github.com/byte5ai/idaria/compare/v0.315.6...v0.316.0
[0.315.6]: https://github.com/byte5ai/idaria/compare/v0.315.5...v0.315.6
[0.315.5]: https://github.com/byte5ai/idaria/compare/v0.315.4...v0.315.5
[0.315.4]: https://github.com/byte5ai/idaria/compare/v0.315.3...v0.315.4
[0.315.3]: https://github.com/byte5ai/idaria/compare/v0.315.2...v0.315.3
[0.315.2]: https://github.com/byte5ai/idaria/compare/v0.315.1...v0.315.2
[0.315.1]: https://github.com/byte5ai/idaria/compare/v0.315.0...v0.315.1
[0.315.0]: https://github.com/byte5ai/idaria/compare/v0.314.4...v0.315.0
[0.314.4]: https://github.com/byte5ai/idaria/compare/v0.314.3...v0.314.4
[0.314.3]: https://github.com/byte5ai/idaria/compare/v0.314.2...v0.314.3
[0.314.2]: https://github.com/byte5ai/idaria/compare/v0.314.1...v0.314.2
[0.314.1]: https://github.com/byte5ai/idaria/compare/v0.314.0...v0.314.1
[0.314.0]: https://github.com/byte5ai/idaria/compare/v0.313.13...v0.314.0
[0.313.13]: https://github.com/byte5ai/idaria/compare/v0.313.12...v0.313.13
[0.313.12]: https://github.com/byte5ai/idaria/compare/v0.313.11...v0.313.12
[0.313.11]: https://github.com/byte5ai/idaria/compare/v0.313.10...v0.313.11
[0.313.10]: https://github.com/byte5ai/idaria/compare/v0.313.9...v0.313.10
[0.313.9]: https://github.com/byte5ai/idaria/compare/v0.313.8...v0.313.9
[0.313.8]: https://github.com/byte5ai/idaria/compare/v0.313.7...v0.313.8
[0.313.7]: https://github.com/byte5ai/idaria/compare/v0.313.6...v0.313.7
[0.313.6]: https://github.com/byte5ai/idaria/compare/v0.313.5...v0.313.6
[0.313.5]: https://github.com/byte5ai/idaria/compare/v0.313.4...v0.313.5
[0.313.4]: https://github.com/byte5ai/idaria/compare/v0.313.3...v0.313.4
[0.313.3]: https://github.com/byte5ai/idaria/compare/v0.313.2...v0.313.3
[0.313.2]: https://github.com/byte5ai/idaria/compare/v0.313.1...v0.313.2
[0.313.1]: https://github.com/byte5ai/idaria/compare/v0.313.0...v0.313.1
[0.313.0]: https://github.com/byte5ai/idaria/compare/v0.312.2...v0.313.0
[0.312.2]: https://github.com/byte5ai/idaria/compare/v0.312.1...v0.312.2
[0.312.1]: https://github.com/byte5ai/idaria/compare/v0.312.0...v0.312.1
[0.312.0]: https://github.com/byte5ai/idaria/compare/v0.311.1...v0.312.0
[0.311.1]: https://github.com/byte5ai/idaria/compare/v0.311.0...v0.311.1
[0.311.0]: https://github.com/byte5ai/idaria/compare/v0.310.0...v0.311.0
[0.310.0]: https://github.com/byte5ai/idaria/compare/v0.309.1...v0.310.0
[0.309.1]: https://github.com/byte5ai/idaria/compare/v0.309.0...v0.309.1
[0.309.0]: https://github.com/byte5ai/idaria/compare/v0.308.0...v0.309.0
[0.308.0]: https://github.com/byte5ai/idaria/compare/v0.307.0...v0.308.0
[0.307.0]: https://github.com/byte5ai/idaria/compare/v0.306.0...v0.307.0
[0.306.0]: https://github.com/byte5ai/idaria/compare/v0.305.2...v0.306.0
[0.305.2]: https://github.com/byte5ai/idaria/compare/v0.305.1...v0.305.2
[0.305.1]: https://github.com/byte5ai/idaria/compare/v0.305.0...v0.305.1
[0.305.0]: https://github.com/byte5ai/idaria/compare/v0.304.2...v0.305.0
[0.304.2]: https://github.com/byte5ai/idaria/compare/v0.304.1...v0.304.2
[0.304.1]: https://github.com/byte5ai/idaria/compare/v0.304.0...v0.304.1
[0.304.0]: https://github.com/byte5ai/idaria/compare/v0.303.0...v0.304.0
[0.303.0]: https://github.com/byte5ai/idaria/compare/v0.302.0...v0.303.0
[0.302.0]: https://github.com/byte5ai/idaria/compare/v0.301.0...v0.302.0
[0.301.0]: https://github.com/byte5ai/idaria/compare/v0.300.0...v0.301.0
[0.300.0]: https://github.com/byte5ai/idaria/compare/v0.299.0...v0.300.0
[0.299.0]: https://github.com/byte5ai/idaria/compare/v0.298.2...v0.299.0
[0.298.2]: https://github.com/byte5ai/idaria/compare/v0.298.1...v0.298.2
[0.298.1]: https://github.com/byte5ai/idaria/compare/v0.298.0...v0.298.1
[0.298.0]: https://github.com/byte5ai/idaria/compare/v0.297.0...v0.298.0
[0.297.0]: https://github.com/byte5ai/idaria/compare/v0.296.0...v0.297.0
[0.296.0]: https://github.com/byte5ai/idaria/compare/v0.295.0...v0.296.0
[0.295.0]: https://github.com/byte5ai/idaria/compare/v0.294.0...v0.295.0
[0.294.0]: https://github.com/byte5ai/idaria/compare/v0.293.0...v0.294.0
[0.293.0]: https://github.com/byte5ai/idaria/compare/v0.292.1...v0.293.0
[0.292.1]: https://github.com/byte5ai/idaria/compare/v0.292.0...v0.292.1
[0.292.0]: https://github.com/byte5ai/idaria/compare/v0.291.9...v0.292.0
[0.291.9]: https://github.com/byte5ai/idaria/compare/v0.291.8...v0.291.9
[0.291.8]: https://github.com/byte5ai/idaria/compare/v0.291.7...v0.291.8
[0.291.7]: https://github.com/byte5ai/idaria/compare/v0.291.6...v0.291.7
[0.291.6]: https://github.com/byte5ai/idaria/compare/v0.291.5...v0.291.6
[0.291.5]: https://github.com/byte5ai/idaria/compare/v0.291.4...v0.291.5
[0.291.4]: https://github.com/byte5ai/idaria/compare/v0.291.3...v0.291.4
[0.291.3]: https://github.com/byte5ai/idaria/compare/v0.291.2...v0.291.3
[0.291.2]: https://github.com/byte5ai/idaria/compare/v0.291.1...v0.291.2
[0.291.1]: https://github.com/byte5ai/idaria/compare/v0.291.0...v0.291.1
[0.291.0]: https://github.com/byte5ai/idaria/compare/v0.290.4...v0.291.0
[0.290.4]: https://github.com/byte5ai/idaria/compare/v0.290.3...v0.290.4
[0.290.3]: https://github.com/byte5ai/idaria/compare/v0.290.2...v0.290.3
[0.290.2]: https://github.com/byte5ai/idaria/compare/v0.290.1...v0.290.2
[0.290.1]: https://github.com/byte5ai/idaria/compare/v0.290.0...v0.290.1
[0.290.0]: https://github.com/byte5ai/idaria/compare/v0.289.0...v0.290.0
[0.289.0]: https://github.com/byte5ai/idaria/compare/v0.288.0...v0.289.0
[0.288.0]: https://github.com/byte5ai/idaria/compare/v0.287.0...v0.288.0
[0.287.0]: https://github.com/byte5ai/idaria/compare/v0.286.0...v0.287.0
[0.286.0]: https://github.com/byte5ai/idaria/compare/v0.285.0...v0.286.0
[0.285.0]: https://github.com/byte5ai/idaria/compare/v0.284.1...v0.285.0
[0.284.1]: https://github.com/byte5ai/idaria/compare/v0.284.0...v0.284.1
[0.284.0]: https://github.com/byte5ai/idaria/compare/v0.283.1...v0.284.0
[0.283.1]: https://github.com/byte5ai/idaria/compare/v0.283.0...v0.283.1
[0.283.0]: https://github.com/byte5ai/idaria/compare/v0.282.0...v0.283.0
[0.282.0]: https://github.com/byte5ai/idaria/compare/v0.281.0...v0.282.0
[0.281.0]: https://github.com/byte5ai/idaria/compare/v0.280.0...v0.281.0
[0.280.0]: https://github.com/byte5ai/idaria/compare/v0.279.1...v0.280.0
[0.279.1]: https://github.com/byte5ai/idaria/compare/v0.279.0...v0.279.1
[0.279.0]: https://github.com/byte5ai/idaria/compare/v0.278.0...v0.279.0
[0.278.0]: https://github.com/byte5ai/idaria/compare/v0.277.3...v0.278.0
[0.277.3]: https://github.com/byte5ai/idaria/compare/v0.277.2...v0.277.3
[0.277.2]: https://github.com/byte5ai/idaria/compare/v0.277.1...v0.277.2
[0.277.1]: https://github.com/byte5ai/idaria/compare/v0.277.0...v0.277.1
[0.277.0]: https://github.com/byte5ai/idaria/compare/v0.276.4...v0.277.0
[0.276.4]: https://github.com/byte5ai/idaria/compare/v0.276.3...v0.276.4
[0.276.3]: https://github.com/byte5ai/idaria/compare/v0.276.2...v0.276.3
[0.276.2]: https://github.com/byte5ai/idaria/compare/v0.276.1...v0.276.2
[0.276.1]: https://github.com/byte5ai/idaria/compare/v0.276.0...v0.276.1
[0.276.0]: https://github.com/byte5ai/idaria/compare/v0.275.0...v0.276.0
[0.275.0]: https://github.com/byte5ai/idaria/compare/v0.274.7...v0.275.0
[0.274.7]: https://github.com/byte5ai/idaria/compare/v0.274.6...v0.274.7
[0.274.6]: https://github.com/byte5ai/idaria/compare/v0.274.5...v0.274.6
[0.274.5]: https://github.com/byte5ai/idaria/compare/v0.274.4...v0.274.5
[0.274.4]: https://github.com/byte5ai/idaria/compare/v0.274.3...v0.274.4
[0.274.3]: https://github.com/byte5ai/idaria/compare/v0.274.2...v0.274.3
[0.274.2]: https://github.com/byte5ai/idaria/compare/v0.274.1...v0.274.2
[0.274.1]: https://github.com/byte5ai/idaria/compare/v0.274.0...v0.274.1
[0.274.0]: https://github.com/byte5ai/idaria/compare/v0.273.1...v0.274.0
[0.273.1]: https://github.com/byte5ai/idaria/compare/v0.273.0...v0.273.1
[0.273.0]: https://github.com/byte5ai/idaria/compare/v0.272.0...v0.273.0
[0.272.0]: https://github.com/byte5ai/idaria/compare/v0.271.1...v0.272.0
[0.271.1]: https://github.com/byte5ai/idaria/compare/v0.271.0...v0.271.1
[0.271.0]: https://github.com/byte5ai/idaria/compare/v0.270.0...v0.271.0
[0.270.0]: https://github.com/byte5ai/idaria/compare/v0.269.3...v0.270.0
[0.269.3]: https://github.com/byte5ai/idaria/compare/v0.269.2...v0.269.3
[0.269.2]: https://github.com/byte5ai/idaria/compare/v0.269.1...v0.269.2
[0.269.1]: https://github.com/byte5ai/idaria/compare/v0.269.0...v0.269.1
[0.269.0]: https://github.com/byte5ai/idaria/compare/v0.268.0...v0.269.0
[0.268.0]: https://github.com/byte5ai/idaria/compare/v0.267.2...v0.268.0
[0.267.2]: https://github.com/byte5ai/idaria/compare/v0.267.1...v0.267.2
[0.267.1]: https://github.com/byte5ai/idaria/compare/v0.267.0...v0.267.1
[0.267.0]: https://github.com/byte5ai/idaria/compare/v0.266.2...v0.267.0
[0.266.2]: https://github.com/byte5ai/idaria/compare/v0.266.1...v0.266.2
[0.266.1]: https://github.com/byte5ai/idaria/compare/v0.266.0...v0.266.1
[0.266.0]: https://github.com/byte5ai/idaria/compare/v0.265.0...v0.266.0
[0.265.0]: https://github.com/byte5ai/idaria/compare/v0.264.0...v0.265.0
[0.264.0]: https://github.com/byte5ai/idaria/compare/v0.263.0...v0.264.0
[0.263.0]: https://github.com/byte5ai/idaria/compare/v0.262.0...v0.263.0
[0.262.0]: https://github.com/byte5ai/idaria/compare/v0.261.0...v0.262.0
[0.261.0]: https://github.com/byte5ai/idaria/compare/v0.260.0...v0.261.0
[0.260.0]: https://github.com/byte5ai/idaria/compare/v0.259.4...v0.260.0
[0.259.4]: https://github.com/byte5ai/idaria/compare/v0.259.3...v0.259.4
[0.259.3]: https://github.com/byte5ai/idaria/compare/v0.259.2...v0.259.3
[0.259.2]: https://github.com/byte5ai/idaria/compare/v0.259.1...v0.259.2
[0.259.1]: https://github.com/byte5ai/idaria/compare/v0.259.0...v0.259.1
[0.259.0]: https://github.com/byte5ai/idaria/compare/v0.258.0...v0.259.0
[0.258.0]: https://github.com/byte5ai/idaria/compare/v0.257.1...v0.258.0
[0.257.1]: https://github.com/byte5ai/idaria/compare/v0.257.0...v0.257.1
[0.257.0]: https://github.com/byte5ai/idaria/compare/v0.256.0...v0.257.0
[0.256.0]: https://github.com/byte5ai/idaria/compare/v0.255.0...v0.256.0
[0.255.0]: https://github.com/byte5ai/idaria/compare/v0.254.3...v0.255.0
[0.254.3]: https://github.com/byte5ai/idaria/compare/v0.254.2...v0.254.3
[0.254.2]: https://github.com/byte5ai/idaria/compare/v0.254.1...v0.254.2
[0.254.1]: https://github.com/byte5ai/idaria/compare/v0.254.0...v0.254.1
[0.254.0]: https://github.com/byte5ai/idaria/compare/v0.253.0...v0.254.0
[0.253.0]: https://github.com/byte5ai/idaria/compare/v0.252.0...v0.253.0
[0.252.0]: https://github.com/byte5ai/idaria/compare/v0.251.0...v0.252.0
[0.251.0]: https://github.com/byte5ai/idaria/compare/v0.250.0...v0.251.0
[0.250.0]: https://github.com/byte5ai/idaria/compare/v0.249.2...v0.250.0
[0.249.2]: https://github.com/byte5ai/idaria/compare/v0.249.1...v0.249.2
[0.249.1]: https://github.com/byte5ai/idaria/compare/v0.249.0...v0.249.1
[0.249.0]: https://github.com/byte5ai/idaria/compare/v0.248.0...v0.249.0
[0.248.0]: https://github.com/byte5ai/idaria/compare/v0.247.0...v0.248.0
[0.247.0]: https://github.com/byte5ai/idaria/compare/v0.246.0...v0.247.0
[0.246.0]: https://github.com/byte5ai/idaria/compare/v0.245.1...v0.246.0
[0.245.1]: https://github.com/byte5ai/idaria/compare/v0.245.0...v0.245.1
[0.245.0]: https://github.com/byte5ai/idaria/compare/v0.244.0...v0.245.0
[0.244.0]: https://github.com/byte5ai/idaria/compare/v0.243.0...v0.244.0
[0.243.0]: https://github.com/byte5ai/idaria/compare/v0.242.0...v0.243.0
[0.242.0]: https://github.com/byte5ai/idaria/compare/v0.241.2...v0.242.0
[0.241.2]: https://github.com/byte5ai/idaria/compare/v0.241.1...v0.241.2
[0.241.1]: https://github.com/byte5ai/idaria/compare/v0.241.0...v0.241.1
[0.241.0]: https://github.com/byte5ai/idaria/compare/v0.240.0...v0.241.0
[0.240.0]: https://github.com/byte5ai/idaria/compare/v0.239.0...v0.240.0
[0.239.0]: https://github.com/byte5ai/idaria/compare/v0.238.1...v0.239.0
[0.238.1]: https://github.com/byte5ai/idaria/compare/v0.238.0...v0.238.1
[0.238.0]: https://github.com/byte5ai/idaria/compare/v0.237.0...v0.238.0
[0.237.0]: https://github.com/byte5ai/idaria/compare/v0.236.0...v0.237.0
[0.236.0]: https://github.com/byte5ai/idaria/compare/v0.235.3...v0.236.0
[0.235.3]: https://github.com/byte5ai/idaria/compare/v0.235.2...v0.235.3
[0.235.2]: https://github.com/byte5ai/idaria/compare/v0.235.1...v0.235.2
[0.235.1]: https://github.com/byte5ai/idaria/compare/v0.235.0...v0.235.1
[0.235.0]: https://github.com/byte5ai/idaria/compare/v0.234.0...v0.235.0
[0.234.0]: https://github.com/byte5ai/idaria/compare/v0.233.0...v0.234.0
[0.233.0]: https://github.com/byte5ai/idaria/compare/v0.232.0...v0.233.0
[0.232.0]: https://github.com/byte5ai/idaria/compare/v0.231.0...v0.232.0
[0.231.0]: https://github.com/byte5ai/idaria/compare/v0.230.5...v0.231.0
[0.230.5]: https://github.com/byte5ai/idaria/compare/v0.230.4...v0.230.5
[0.230.4]: https://github.com/byte5ai/idaria/compare/v0.230.3...v0.230.4
[0.230.3]: https://github.com/byte5ai/idaria/compare/v0.230.2...v0.230.3
[0.230.2]: https://github.com/byte5ai/idaria/compare/v0.230.1...v0.230.2
[0.230.1]: https://github.com/byte5ai/idaria/compare/v0.230.0...v0.230.1
[0.230.0]: https://github.com/byte5ai/idaria/compare/v0.229.5...v0.230.0
[0.229.5]: https://github.com/byte5ai/idaria/compare/v0.229.4...v0.229.5
[0.229.4]: https://github.com/byte5ai/idaria/compare/v0.229.3...v0.229.4
[0.229.3]: https://github.com/byte5ai/idaria/compare/v0.229.2...v0.229.3
[0.229.2]: https://github.com/byte5ai/idaria/compare/v0.229.1...v0.229.2
[0.229.1]: https://github.com/byte5ai/idaria/compare/v0.229.0...v0.229.1
[0.229.0]: https://github.com/byte5ai/idaria/compare/v0.228.7...v0.229.0
[0.228.7]: https://github.com/byte5ai/idaria/compare/v0.228.6...v0.228.7
[0.228.6]: https://github.com/byte5ai/idaria/compare/v0.228.5...v0.228.6
[0.228.5]: https://github.com/byte5ai/idaria/compare/v0.228.4...v0.228.5
[0.228.4]: https://github.com/byte5ai/idaria/compare/v0.228.3...v0.228.4
[0.228.3]: https://github.com/byte5ai/idaria/compare/v0.228.2...v0.228.3
[0.228.2]: https://github.com/byte5ai/idaria/compare/v0.228.1...v0.228.2
[0.228.1]: https://github.com/byte5ai/idaria/compare/v0.228.0...v0.228.1
[0.228.0]: https://github.com/byte5ai/idaria/compare/v0.227.19...v0.228.0
[0.227.19]: https://github.com/byte5ai/idaria/compare/v0.227.18...v0.227.19
[0.227.18]: https://github.com/byte5ai/idaria/compare/v0.227.17...v0.227.18
[0.227.17]: https://github.com/byte5ai/idaria/compare/v0.227.16...v0.227.17
[0.227.16]: https://github.com/byte5ai/idaria/compare/v0.227.15...v0.227.16
[0.227.15]: https://github.com/byte5ai/idaria/compare/v0.227.14...v0.227.15
[0.227.14]: https://github.com/byte5ai/idaria/compare/v0.227.13...v0.227.14
[0.227.13]: https://github.com/byte5ai/idaria/compare/v0.227.12...v0.227.13
[0.227.12]: https://github.com/byte5ai/idaria/compare/v0.227.11...v0.227.12
[0.227.11]: https://github.com/byte5ai/idaria/compare/v0.227.10...v0.227.11
[0.227.10]: https://github.com/byte5ai/idaria/compare/v0.227.9...v0.227.10
[0.227.9]: https://github.com/byte5ai/idaria/compare/v0.227.8...v0.227.9
[0.227.8]: https://github.com/byte5ai/idaria/compare/v0.227.7...v0.227.8
[0.227.7]: https://github.com/byte5ai/idaria/compare/v0.227.6...v0.227.7
[0.227.6]: https://github.com/byte5ai/idaria/compare/v0.227.5...v0.227.6
[0.227.5]: https://github.com/byte5ai/idaria/compare/v0.227.4...v0.227.5
[0.227.4]: https://github.com/byte5ai/idaria/compare/v0.227.3...v0.227.4
[0.227.3]: https://github.com/byte5ai/idaria/compare/v0.227.2...v0.227.3
[0.227.2]: https://github.com/byte5ai/idaria/compare/v0.227.1...v0.227.2
[0.227.1]: https://github.com/byte5ai/idaria/compare/v0.227.0...v0.227.1
[0.227.0]: https://github.com/byte5ai/idaria/compare/v0.226.0...v0.227.0
[0.226.0]: https://github.com/byte5ai/idaria/compare/v0.225.0...v0.226.0
[0.225.0]: https://github.com/byte5ai/idaria/compare/v0.224.1...v0.225.0
[0.224.1]: https://github.com/byte5ai/idaria/compare/v0.224.0...v0.224.1
[0.224.0]: https://github.com/byte5ai/idaria/compare/v0.223.0...v0.224.0
[0.223.0]: https://github.com/byte5ai/idaria/compare/v0.222.0...v0.223.0
[0.222.0]: https://github.com/byte5ai/idaria/compare/v0.221.0...v0.222.0
[0.221.0]: https://github.com/byte5ai/idaria/compare/v0.220.0...v0.221.0
[0.220.0]: https://github.com/byte5ai/idaria/compare/v0.219.0...v0.220.0
[0.219.0]: https://github.com/byte5ai/idaria/compare/v0.218.0...v0.219.0
[0.218.0]: https://github.com/byte5ai/idaria/compare/v0.217.0...v0.218.0
[0.217.0]: https://github.com/byte5ai/idaria/compare/v0.216.0...v0.217.0
[0.216.0]: https://github.com/byte5ai/idaria/compare/v0.215.0...v0.216.0
[0.215.0]: https://github.com/byte5ai/idaria/compare/v0.214.3...v0.215.0
[0.214.3]: https://github.com/byte5ai/idaria/compare/v0.214.2...v0.214.3
[0.214.2]: https://github.com/byte5ai/idaria/compare/v0.214.1...v0.214.2
[0.214.1]: https://github.com/byte5ai/idaria/compare/v0.214.0...v0.214.1
[0.214.0]: https://github.com/byte5ai/idaria/compare/v0.213.0...v0.214.0
[0.213.0]: https://github.com/byte5ai/idaria/compare/v0.212.1...v0.213.0
[0.212.1]: https://github.com/byte5ai/idaria/compare/v0.212.0...v0.212.1
[0.212.0]: https://github.com/byte5ai/idaria/compare/v0.211.0...v0.212.0
[0.211.0]: https://github.com/byte5ai/idaria/compare/v0.210.0...v0.211.0
[0.210.0]: https://github.com/byte5ai/idaria/compare/v0.209.0...v0.210.0
[0.209.0]: https://github.com/byte5ai/idaria/compare/v0.208.0...v0.209.0
[0.208.0]: https://github.com/byte5ai/idaria/compare/v0.207.0...v0.208.0
[0.207.0]: https://github.com/byte5ai/idaria/compare/v0.206.0...v0.207.0
[0.206.0]: https://github.com/byte5ai/idaria/compare/v0.205.0...v0.206.0
[0.205.0]: https://github.com/byte5ai/idaria/compare/v0.204.0...v0.205.0
[0.204.0]: https://github.com/byte5ai/idaria/compare/v0.203.4...v0.204.0
[0.203.4]: https://github.com/byte5ai/idaria/compare/v0.203.3...v0.203.4
[0.203.3]: https://github.com/byte5ai/idaria/compare/v0.203.2...v0.203.3
[0.203.2]: https://github.com/byte5ai/idaria/compare/v0.203.1...v0.203.2
[0.203.1]: https://github.com/byte5ai/idaria/compare/v0.203.0...v0.203.1
[0.203.0]: https://github.com/byte5ai/idaria/compare/v0.202.6...v0.203.0
[0.202.6]: https://github.com/byte5ai/idaria/compare/v0.202.5...v0.202.6
[0.202.5]: https://github.com/byte5ai/idaria/compare/v0.202.4...v0.202.5
[0.202.4]: https://github.com/byte5ai/idaria/compare/v0.202.3...v0.202.4
[0.202.3]: https://github.com/byte5ai/idaria/compare/v0.202.2...v0.202.3
[0.202.2]: https://github.com/byte5ai/idaria/compare/v0.202.1...v0.202.2
[0.202.1]: https://github.com/byte5ai/idaria/compare/v0.202.0...v0.202.1
[0.202.0]: https://github.com/byte5ai/idaria/compare/v0.201.5...v0.202.0
[0.201.5]: https://github.com/byte5ai/idaria/compare/v0.201.4...v0.201.5
[0.201.4]: https://github.com/byte5ai/idaria/compare/v0.201.3...v0.201.4
[0.201.3]: https://github.com/byte5ai/idaria/compare/v0.201.2...v0.201.3
[0.201.2]: https://github.com/byte5ai/idaria/compare/v0.201.1...v0.201.2
[0.201.1]: https://github.com/byte5ai/idaria/compare/v0.201.0...v0.201.1
[0.201.0]: https://github.com/byte5ai/idaria/compare/v0.200.4...v0.201.0
[0.200.4]: https://github.com/byte5ai/idaria/compare/v0.200.3...v0.200.4
[0.200.3]: https://github.com/byte5ai/idaria/compare/v0.200.2...v0.200.3
[0.200.2]: https://github.com/byte5ai/idaria/compare/v0.200.1...v0.200.2
[0.200.1]: https://github.com/byte5ai/idaria/compare/v0.200.0...v0.200.1
[0.200.0]: https://github.com/byte5ai/idaria/compare/v0.199.0...v0.200.0
[0.199.0]: https://github.com/byte5ai/idaria/compare/v0.198.1...v0.199.0
[0.198.1]: https://github.com/byte5ai/idaria/compare/v0.198.0...v0.198.1
[0.198.0]: https://github.com/byte5ai/idaria/compare/v0.197.0...v0.198.0
[0.197.0]: https://github.com/byte5ai/idaria/compare/v0.196.0...v0.197.0
[0.196.0]: https://github.com/byte5ai/idaria/compare/v0.195.2...v0.196.0
[0.195.2]: https://github.com/byte5ai/idaria/compare/v0.195.1...v0.195.2
[0.195.1]: https://github.com/byte5ai/idaria/compare/v0.195.0...v0.195.1
[0.195.0]: https://github.com/byte5ai/idaria/compare/v0.194.1...v0.195.0
[0.194.1]: https://github.com/byte5ai/idaria/compare/v0.194.0...v0.194.1
[0.194.0]: https://github.com/byte5ai/idaria/compare/v0.193.1...v0.194.0
[0.193.1]: https://github.com/byte5ai/idaria/compare/v0.193.0...v0.193.1
[0.193.0]: https://github.com/byte5ai/idaria/compare/v0.192.0...v0.193.0
[0.192.0]: https://github.com/byte5ai/idaria/compare/v0.191.0...v0.192.0
[0.191.0]: https://github.com/byte5ai/idaria/compare/v0.190.2...v0.191.0
[0.190.2]: https://github.com/byte5ai/idaria/compare/v0.190.1...v0.190.2
[0.190.1]: https://github.com/byte5ai/idaria/compare/v0.190.0...v0.190.1
[0.190.0]: https://github.com/byte5ai/idaria/compare/v0.189.1...v0.190.0
[0.189.1]: https://github.com/byte5ai/idaria/compare/v0.189.0...v0.189.1
[0.189.0]: https://github.com/byte5ai/idaria/compare/v0.188.1...v0.189.0
[0.188.1]: https://github.com/byte5ai/idaria/compare/v0.188.0...v0.188.1
[0.188.0]: https://github.com/byte5ai/idaria/compare/v0.187.5...v0.188.0
[0.187.5]: https://github.com/byte5ai/idaria/compare/v0.187.4...v0.187.5
[0.187.4]: https://github.com/byte5ai/idaria/compare/v0.187.3...v0.187.4
[0.187.3]: https://github.com/byte5ai/idaria/compare/v0.187.2...v0.187.3
[0.187.2]: https://github.com/byte5ai/idaria/compare/v0.187.1...v0.187.2
[0.187.1]: https://github.com/byte5ai/idaria/compare/v0.187.0...v0.187.1
[0.187.0]: https://github.com/byte5ai/idaria/compare/v0.186.0...v0.187.0
[0.186.0]: https://github.com/byte5ai/idaria/compare/v0.185.1...v0.186.0
[0.185.1]: https://github.com/byte5ai/idaria/compare/v0.185.0...v0.185.1
[0.185.0]: https://github.com/byte5ai/idaria/compare/v0.184.0...v0.185.0
[0.184.0]: https://github.com/byte5ai/idaria/compare/v0.183.2...v0.184.0
[0.183.2]: https://github.com/byte5ai/idaria/compare/v0.183.1...v0.183.2
[0.183.1]: https://github.com/byte5ai/idaria/compare/v0.183.0...v0.183.1
[0.183.0]: https://github.com/byte5ai/idaria/compare/v0.182.0...v0.183.0
[0.182.0]: https://github.com/byte5ai/idaria/compare/v0.181.10...v0.182.0
[0.181.10]: https://github.com/byte5ai/idaria/compare/v0.181.9...v0.181.10
[0.181.9]: https://github.com/byte5ai/idaria/compare/v0.181.8...v0.181.9
[0.181.8]: https://github.com/byte5ai/idaria/compare/v0.181.7...v0.181.8
[0.181.7]: https://github.com/byte5ai/idaria/compare/v0.181.6...v0.181.7
[0.181.6]: https://github.com/byte5ai/idaria/compare/v0.181.5...v0.181.6
[0.181.5]: https://github.com/byte5ai/idaria/compare/v0.181.4...v0.181.5
[0.181.4]: https://github.com/byte5ai/idaria/compare/v0.181.3...v0.181.4
[0.181.3]: https://github.com/byte5ai/idaria/compare/v0.181.2...v0.181.3
[0.181.2]: https://github.com/byte5ai/idaria/compare/v0.181.1...v0.181.2
[0.181.1]: https://github.com/byte5ai/idaria/compare/v0.181.0...v0.181.1
[0.181.0]: https://github.com/byte5ai/idaria/compare/v0.180.2...v0.181.0
[0.180.2]: https://github.com/byte5ai/idaria/compare/v0.180.1...v0.180.2
[0.180.1]: https://github.com/byte5ai/idaria/compare/v0.180.0...v0.180.1
[0.180.0]: https://github.com/byte5ai/idaria/compare/v0.179.1...v0.180.0
[0.179.1]: https://github.com/byte5ai/idaria/compare/v0.179.0...v0.179.1
[0.179.0]: https://github.com/byte5ai/idaria/compare/v0.178.9...v0.179.0
[0.178.9]: https://github.com/byte5ai/idaria/compare/v0.178.8...v0.178.9
[0.178.8]: https://github.com/byte5ai/idaria/compare/v0.178.7...v0.178.8
[0.178.7]: https://github.com/byte5ai/idaria/compare/v0.178.6...v0.178.7
[0.178.6]: https://github.com/byte5ai/idaria/compare/v0.178.5...v0.178.6
[0.178.5]: https://github.com/byte5ai/idaria/compare/v0.178.4...v0.178.5
[0.178.4]: https://github.com/byte5ai/idaria/compare/v0.178.3...v0.178.4
[0.178.3]: https://github.com/byte5ai/idaria/compare/v0.178.2...v0.178.3
[0.178.2]: https://github.com/byte5ai/idaria/compare/v0.178.1...v0.178.2
[0.178.1]: https://github.com/byte5ai/idaria/compare/v0.178.0...v0.178.1
[0.178.0]: https://github.com/byte5ai/idaria/compare/v0.177.3...v0.178.0
[0.177.3]: https://github.com/byte5ai/idaria/compare/v0.177.2...v0.177.3
[0.177.2]: https://github.com/byte5ai/idaria/compare/v0.177.1...v0.177.2
[0.177.1]: https://github.com/byte5ai/idaria/compare/v0.177.0...v0.177.1
[0.177.0]: https://github.com/byte5ai/idaria/compare/v0.176.0...v0.177.0
[0.176.0]: https://github.com/byte5ai/idaria/compare/v0.175.0...v0.176.0
[0.175.0]: https://github.com/byte5ai/idaria/compare/v0.174.1...v0.175.0
[0.174.1]: https://github.com/byte5ai/idaria/compare/v0.174.0...v0.174.1
[0.174.0]: https://github.com/byte5ai/idaria/compare/v0.173.0...v0.174.0
[0.173.0]: https://github.com/byte5ai/idaria/compare/v0.172.0...v0.173.0
[0.172.0]: https://github.com/byte5ai/idaria/compare/v0.171.6...v0.172.0
[0.171.6]: https://github.com/byte5ai/idaria/compare/v0.171.5...v0.171.6
[0.171.5]: https://github.com/byte5ai/idaria/compare/v0.171.4...v0.171.5
[0.171.4]: https://github.com/byte5ai/idaria/compare/v0.171.3...v0.171.4
[0.171.3]: https://github.com/byte5ai/idaria/compare/v0.171.2...v0.171.3
[0.171.2]: https://github.com/byte5ai/idaria/compare/v0.171.1...v0.171.2
[0.171.1]: https://github.com/byte5ai/idaria/compare/v0.171.0...v0.171.1
[0.171.0]: https://github.com/byte5ai/idaria/compare/v0.170.1...v0.171.0
[0.170.1]: https://github.com/byte5ai/idaria/compare/v0.170.0...v0.170.1
[0.170.0]: https://github.com/byte5ai/idaria/compare/v0.169.0...v0.170.0
[0.169.0]: https://github.com/byte5ai/idaria/compare/v0.168.9...v0.169.0
[0.168.9]: https://github.com/byte5ai/idaria/compare/v0.168.8...v0.168.9
[0.168.8]: https://github.com/byte5ai/idaria/compare/v0.168.7...v0.168.8
[0.168.7]: https://github.com/byte5ai/idaria/compare/v0.168.6...v0.168.7
[0.168.6]: https://github.com/byte5ai/idaria/compare/v0.168.5...v0.168.6
[0.168.5]: https://github.com/byte5ai/idaria/compare/v0.168.4...v0.168.5
[0.168.4]: https://github.com/byte5ai/idaria/compare/v0.168.3...v0.168.4
[0.168.3]: https://github.com/byte5ai/idaria/compare/v0.168.2...v0.168.3
[0.168.2]: https://github.com/byte5ai/idaria/compare/v0.168.1...v0.168.2
[0.168.1]: https://github.com/byte5ai/idaria/compare/v0.168.0...v0.168.1
[0.168.0]: https://github.com/byte5ai/idaria/compare/v0.167.17...v0.168.0
[0.167.17]: https://github.com/byte5ai/idaria/compare/v0.167.16...v0.167.17
[0.167.16]: https://github.com/byte5ai/idaria/compare/v0.167.15...v0.167.16
[0.167.15]: https://github.com/byte5ai/idaria/compare/v0.167.14...v0.167.15
[0.167.14]: https://github.com/byte5ai/idaria/compare/v0.167.13...v0.167.14
[0.167.13]: https://github.com/byte5ai/idaria/compare/v0.167.12...v0.167.13
[0.167.12]: https://github.com/byte5ai/idaria/compare/v0.167.11...v0.167.12
[0.167.11]: https://github.com/byte5ai/idaria/compare/v0.167.10...v0.167.11
[0.167.10]: https://github.com/byte5ai/idaria/compare/v0.167.9...v0.167.10
[0.167.9]: https://github.com/byte5ai/idaria/compare/v0.167.8...v0.167.9
[0.167.8]: https://github.com/byte5ai/idaria/compare/v0.167.7...v0.167.8
[0.167.7]: https://github.com/byte5ai/idaria/compare/v0.167.6...v0.167.7
[0.167.6]: https://github.com/byte5ai/idaria/compare/v0.167.5...v0.167.6
[0.167.5]: https://github.com/byte5ai/idaria/compare/v0.167.4...v0.167.5
[0.167.4]: https://github.com/byte5ai/idaria/compare/v0.167.3...v0.167.4
[0.167.3]: https://github.com/byte5ai/idaria/compare/v0.167.2...v0.167.3
[0.167.2]: https://github.com/byte5ai/idaria/compare/v0.167.1...v0.167.2
[0.167.1]: https://github.com/byte5ai/idaria/compare/v0.167.0...v0.167.1
[0.167.0]: https://github.com/byte5ai/idaria/compare/v0.166.6...v0.167.0
[0.166.6]: https://github.com/byte5ai/idaria/compare/v0.166.5...v0.166.6
[0.166.5]: https://github.com/byte5ai/idaria/compare/v0.166.4...v0.166.5
[0.166.4]: https://github.com/byte5ai/idaria/compare/v0.166.3...v0.166.4
[0.166.3]: https://github.com/byte5ai/idaria/compare/v0.166.2...v0.166.3
[0.166.2]: https://github.com/byte5ai/idaria/compare/v0.166.1...v0.166.2
[0.166.1]: https://github.com/byte5ai/idaria/compare/v0.166.0...v0.166.1
[0.166.0]: https://github.com/byte5ai/idaria/compare/v0.165.1...v0.166.0
[0.165.1]: https://github.com/byte5ai/idaria/compare/v0.165.0...v0.165.1
[0.165.0]: https://github.com/byte5ai/idaria/compare/v0.164.1...v0.165.0
[0.164.1]: https://github.com/byte5ai/idaria/compare/v0.164.0...v0.164.1
[0.164.0]: https://github.com/byte5ai/idaria/compare/v0.163.5...v0.164.0
[0.163.5]: https://github.com/byte5ai/idaria/compare/v0.163.4...v0.163.5
[0.163.4]: https://github.com/byte5ai/idaria/compare/v0.163.3...v0.163.4
[0.163.3]: https://github.com/byte5ai/idaria/compare/v0.163.2...v0.163.3
[0.163.2]: https://github.com/byte5ai/idaria/compare/v0.163.1...v0.163.2
[0.163.1]: https://github.com/byte5ai/idaria/compare/v0.163.0...v0.163.1
[0.163.0]: https://github.com/byte5ai/idaria/compare/v0.162.0...v0.163.0
[0.162.0]: https://github.com/byte5ai/idaria/compare/v0.161.2...v0.162.0
[0.161.2]: https://github.com/byte5ai/idaria/compare/v0.161.1...v0.161.2
[0.161.1]: https://github.com/byte5ai/idaria/compare/v0.161.0...v0.161.1
[0.161.0]: https://github.com/byte5ai/idaria/compare/v0.160.2...v0.161.0
[0.160.2]: https://github.com/byte5ai/idaria/compare/v0.160.1...v0.160.2
[0.160.1]: https://github.com/byte5ai/idaria/compare/v0.160.0...v0.160.1
[0.160.0]: https://github.com/byte5ai/idaria/compare/v0.159.2...v0.160.0
[0.159.2]: https://github.com/byte5ai/idaria/compare/v0.159.1...v0.159.2
[0.159.1]: https://github.com/byte5ai/idaria/compare/v0.159.0...v0.159.1
[0.159.0]: https://github.com/byte5ai/idaria/compare/v0.158.2...v0.159.0
[0.158.2]: https://github.com/byte5ai/idaria/compare/v0.158.1...v0.158.2
[0.158.1]: https://github.com/byte5ai/idaria/compare/v0.158.0...v0.158.1
[0.158.0]: https://github.com/byte5ai/idaria/compare/v0.157.0...v0.158.0
[0.157.0]: https://github.com/byte5ai/idaria/compare/v0.156.0...v0.157.0
[0.156.0]: https://github.com/byte5ai/idaria/compare/v0.155.0...v0.156.0
[0.155.0]: https://github.com/byte5ai/idaria/compare/v0.154.1...v0.155.0
[0.154.1]: https://github.com/byte5ai/idaria/compare/v0.154.0...v0.154.1
[0.154.0]: https://github.com/byte5ai/idaria/compare/v0.153.0...v0.154.0
[0.153.0]: https://github.com/byte5ai/idaria/compare/v0.152.0...v0.153.0
[0.152.0]: https://github.com/byte5ai/idaria/compare/v0.151.0...v0.152.0
[0.151.0]: https://github.com/byte5ai/idaria/compare/v0.150.1...v0.151.0
[0.150.1]: https://github.com/byte5ai/idaria/compare/v0.150.0...v0.150.1
[0.150.0]: https://github.com/byte5ai/idaria/compare/v0.149.2...v0.150.0
[0.149.2]: https://github.com/byte5ai/idaria/compare/v0.149.1...v0.149.2
[0.149.1]: https://github.com/byte5ai/idaria/compare/v0.149.0...v0.149.1
[0.149.0]: https://github.com/byte5ai/idaria/compare/v0.148.0...v0.149.0
[0.148.0]: https://github.com/byte5ai/idaria/compare/v0.147.17...v0.148.0
[0.147.17]: https://github.com/byte5ai/idaria/compare/v0.147.16...v0.147.17
[0.147.16]: https://github.com/byte5ai/idaria/compare/v0.147.15...v0.147.16
[0.147.15]: https://github.com/byte5ai/idaria/compare/v0.147.14...v0.147.15
[0.147.14]: https://github.com/byte5ai/idaria/compare/v0.147.13...v0.147.14
[0.147.13]: https://github.com/byte5ai/idaria/compare/v0.147.12...v0.147.13
[0.147.12]: https://github.com/byte5ai/idaria/compare/v0.147.11...v0.147.12
[0.147.11]: https://github.com/byte5ai/idaria/compare/v0.147.10...v0.147.11
[0.147.10]: https://github.com/byte5ai/idaria/compare/v0.147.9...v0.147.10
[0.147.9]: https://github.com/byte5ai/idaria/compare/v0.147.8...v0.147.9
[0.147.8]: https://github.com/byte5ai/idaria/compare/v0.147.7...v0.147.8
[0.147.7]: https://github.com/byte5ai/idaria/compare/v0.147.6...v0.147.7
[0.147.6]: https://github.com/byte5ai/idaria/compare/v0.147.5...v0.147.6
[0.147.5]: https://github.com/byte5ai/idaria/compare/v0.147.4...v0.147.5
[0.147.4]: https://github.com/byte5ai/idaria/compare/v0.147.3...v0.147.4
[0.147.3]: https://github.com/byte5ai/idaria/compare/v0.147.2...v0.147.3
[0.147.2]: https://github.com/byte5ai/idaria/compare/v0.147.1...v0.147.2
[0.147.1]: https://github.com/byte5ai/idaria/compare/v0.147.0...v0.147.1
[0.147.0]: https://github.com/byte5ai/idaria/compare/v0.146.6...v0.147.0
[0.146.6]: https://github.com/byte5ai/idaria/compare/v0.146.5...v0.146.6
[0.146.5]: https://github.com/byte5ai/idaria/compare/v0.146.4...v0.146.5
[0.146.4]: https://github.com/byte5ai/idaria/compare/v0.146.3...v0.146.4
[0.146.3]: https://github.com/byte5ai/idaria/compare/v0.146.2...v0.146.3
[0.146.2]: https://github.com/byte5ai/idaria/compare/v0.146.1...v0.146.2
[0.146.1]: https://github.com/byte5ai/idaria/compare/v0.146.0...v0.146.1
[0.146.0]: https://github.com/byte5ai/idaria/compare/v0.145.0...v0.146.0
[0.145.0]: https://github.com/byte5ai/idaria/compare/v0.144.0...v0.145.0
[0.144.0]: https://github.com/byte5ai/idaria/compare/v0.143.0...v0.144.0
[0.143.0]: https://github.com/byte5ai/idaria/compare/v0.142.4...v0.143.0
[0.142.4]: https://github.com/byte5ai/idaria/compare/v0.142.3...v0.142.4
[0.142.3]: https://github.com/byte5ai/idaria/compare/v0.142.2...v0.142.3
[0.142.2]: https://github.com/byte5ai/idaria/compare/v0.142.1...v0.142.2
[0.142.1]: https://github.com/byte5ai/idaria/compare/v0.142.0...v0.142.1
[0.142.0]: https://github.com/byte5ai/idaria/compare/v0.141.0...v0.142.0
[0.141.0]: https://github.com/byte5ai/idaria/compare/v0.140.3...v0.141.0
[0.140.3]: https://github.com/byte5ai/idaria/compare/v0.140.2...v0.140.3
[0.140.2]: https://github.com/byte5ai/idaria/compare/v0.140.1...v0.140.2
[0.140.1]: https://github.com/byte5ai/idaria/compare/v0.140.0...v0.140.1
[0.140.0]: https://github.com/byte5ai/idaria/compare/v0.139.1...v0.140.0
[0.139.1]: https://github.com/byte5ai/idaria/compare/v0.139.0...v0.139.1
[0.139.0]: https://github.com/byte5ai/idaria/compare/v0.138.2...v0.139.0
[0.138.2]: https://github.com/byte5ai/idaria/compare/v0.138.1...v0.138.2
[0.138.1]: https://github.com/byte5ai/idaria/compare/v0.138.0...v0.138.1
[0.138.0]: https://github.com/byte5ai/idaria/compare/v0.137.5...v0.138.0
[0.137.5]: https://github.com/byte5ai/idaria/compare/v0.137.4...v0.137.5
[0.137.4]: https://github.com/byte5ai/idaria/compare/v0.137.3...v0.137.4
[0.137.3]: https://github.com/byte5ai/idaria/compare/v0.137.2...v0.137.3
[0.137.2]: https://github.com/byte5ai/idaria/compare/v0.137.1...v0.137.2
[0.137.1]: https://github.com/byte5ai/idaria/compare/v0.137.0...v0.137.1
[0.137.0]: https://github.com/byte5ai/idaria/compare/v0.136.2...v0.137.0
[0.136.2]: https://github.com/byte5ai/idaria/compare/v0.136.1...v0.136.2
[0.136.1]: https://github.com/byte5ai/idaria/compare/v0.136.0...v0.136.1
[0.136.0]: https://github.com/byte5ai/idaria/compare/v0.135.0...v0.136.0
[0.135.0]: https://github.com/byte5ai/idaria/compare/v0.134.3...v0.135.0
[0.134.3]: https://github.com/byte5ai/idaria/compare/v0.134.2...v0.134.3
[0.134.2]: https://github.com/byte5ai/idaria/compare/v0.134.1...v0.134.2
[0.134.1]: https://github.com/byte5ai/idaria/compare/v0.134.0...v0.134.1
[0.134.0]: https://github.com/byte5ai/idaria/compare/v0.133.0...v0.134.0
[0.133.0]: https://github.com/byte5ai/idaria/compare/v0.132.0...v0.133.0
[0.132.0]: https://github.com/byte5ai/idaria/compare/v0.131.0...v0.132.0
[0.131.0]: https://github.com/byte5ai/idaria/compare/v0.130.0...v0.131.0
[0.130.0]: https://github.com/byte5ai/idaria/compare/v0.129.0...v0.130.0
[0.129.0]: https://github.com/byte5ai/idaria/compare/v0.128.0...v0.129.0
[0.128.0]: https://github.com/byte5ai/idaria/compare/v0.127.0...v0.128.0
[0.127.0]: https://github.com/byte5ai/idaria/compare/v0.126.1...v0.127.0
[0.126.1]: https://github.com/byte5ai/idaria/compare/v0.126.0...v0.126.1
[0.126.0]: https://github.com/byte5ai/idaria/compare/v0.125.0...v0.126.0
[0.125.0]: https://github.com/byte5ai/idaria/compare/v0.124.0...v0.125.0
[0.124.0]: https://github.com/byte5ai/idaria/compare/v0.123.0...v0.124.0
[0.123.0]: https://github.com/byte5ai/idaria/compare/v0.122.0...v0.123.0
[0.122.0]: https://github.com/byte5ai/idaria/compare/v0.121.0...v0.122.0
[0.121.0]: https://github.com/byte5ai/idaria/compare/v0.120.0...v0.121.0
[0.120.0]: https://github.com/byte5ai/idaria/compare/v0.119.0...v0.120.0
[0.119.0]: https://github.com/byte5ai/idaria/compare/v0.118.0...v0.119.0
[0.118.0]: https://github.com/byte5ai/idaria/compare/v0.117.1...v0.118.0
[0.117.1]: https://github.com/byte5ai/idaria/compare/v0.117.0...v0.117.1
[0.117.0]: https://github.com/byte5ai/idaria/compare/v0.116.0...v0.117.0
[0.116.0]: https://github.com/byte5ai/idaria/compare/v0.115.3...v0.116.0
[0.115.3]: https://github.com/byte5ai/idaria/compare/v0.115.2...v0.115.3
[0.115.2]: https://github.com/byte5ai/idaria/compare/v0.115.1...v0.115.2
[0.115.1]: https://github.com/byte5ai/idaria/compare/v0.115.0...v0.115.1
[0.115.0]: https://github.com/byte5ai/idaria/compare/v0.114.0...v0.115.0
[0.114.0]: https://github.com/byte5ai/idaria/compare/v0.113.1...v0.114.0
[0.113.1]: https://github.com/byte5ai/idaria/compare/v0.113.0...v0.113.1
[0.113.0]: https://github.com/byte5ai/idaria/compare/v0.112.0...v0.113.0
[0.112.0]: https://github.com/byte5ai/idaria/compare/v0.111.0...v0.112.0
[0.111.0]: https://github.com/byte5ai/idaria/compare/v0.110.0...v0.111.0
[0.110.0]: https://github.com/byte5ai/idaria/compare/v0.109.0...v0.110.0
[0.109.0]: https://github.com/byte5ai/idaria/compare/v0.108.0...v0.109.0
[0.108.0]: https://github.com/byte5ai/idaria/compare/v0.107.0...v0.108.0
[0.107.0]: https://github.com/byte5ai/idaria/compare/v0.106.0...v0.107.0
[0.106.0]: https://github.com/byte5ai/idaria/compare/v0.105.0...v0.106.0
[0.105.0]: https://github.com/byte5ai/idaria/compare/v0.104.0...v0.105.0
[0.104.0]: https://github.com/byte5ai/idaria/compare/v0.103.0...v0.104.0
[0.103.0]: https://github.com/byte5ai/idaria/compare/v0.102.0...v0.103.0
[0.102.0]: https://github.com/byte5ai/idaria/compare/v0.101.0...v0.102.0
[0.101.0]: https://github.com/byte5ai/idaria/compare/v0.100.0...v0.101.0
[0.100.0]: https://github.com/byte5ai/idaria/compare/v0.99.0...v0.100.0
[0.99.0]: https://github.com/byte5ai/idaria/compare/v0.98.4...v0.99.0
[0.98.4]: https://github.com/byte5ai/idaria/compare/v0.98.3...v0.98.4
[0.98.3]: https://github.com/byte5ai/idaria/compare/v0.98.2...v0.98.3
[0.98.2]: https://github.com/byte5ai/idaria/compare/v0.98.1...v0.98.2
[0.98.1]: https://github.com/byte5ai/idaria/compare/v0.98.0...v0.98.1
[0.98.0]: https://github.com/byte5ai/idaria/compare/v0.97.0...v0.98.0
[0.97.0]: https://github.com/byte5ai/idaria/compare/v0.96.1...v0.97.0
[0.96.1]: https://github.com/byte5ai/idaria/compare/v0.96.0...v0.96.1
[0.96.0]: https://github.com/byte5ai/idaria/compare/v0.95.1...v0.96.0
[0.95.1]: https://github.com/byte5ai/idaria/compare/v0.95.0...v0.95.1
[0.95.0]: https://github.com/byte5ai/idaria/compare/v0.94.0...v0.95.0
[0.94.0]: https://github.com/byte5ai/idaria/compare/v0.93.0...v0.94.0
[0.93.0]: https://github.com/byte5ai/idaria/compare/v0.92.0...v0.93.0
[0.92.0]: https://github.com/byte5ai/idaria/compare/v0.91.0...v0.92.0
[0.91.0]: https://github.com/byte5ai/idaria/compare/v0.90.1...v0.91.0
[0.90.1]: https://github.com/byte5ai/idaria/compare/v0.90.0...v0.90.1
[0.90.0]: https://github.com/byte5ai/idaria/compare/v0.89.0...v0.90.0
[0.89.0]: https://github.com/byte5ai/idaria/compare/v0.88.0...v0.89.0
[0.88.0]: https://github.com/byte5ai/idaria/compare/v0.87.0...v0.88.0
[0.87.0]: https://github.com/byte5ai/idaria/compare/v0.86.0...v0.87.0
[0.86.0]: https://github.com/byte5ai/idaria/compare/v0.85.0...v0.86.0
[0.85.0]: https://github.com/byte5ai/idaria/compare/v0.84.0...v0.85.0
[0.84.0]: https://github.com/byte5ai/idaria/compare/v0.83.0...v0.84.0
[0.83.0]: https://github.com/byte5ai/idaria/compare/v0.82.0...v0.83.0
[0.82.0]: https://github.com/byte5ai/idaria/compare/v0.81.2...v0.82.0
[0.81.2]: https://github.com/byte5ai/idaria/compare/v0.81.1...v0.81.2
[0.81.1]: https://github.com/byte5ai/idaria/compare/v0.81.0...v0.81.1
[0.81.0]: https://github.com/byte5ai/idaria/compare/v0.80.0...v0.81.0
[0.80.0]: https://github.com/byte5ai/idaria/compare/v0.79.3...v0.80.0
[0.79.3]: https://github.com/byte5ai/idaria/compare/v0.79.2...v0.79.3
[0.79.2]: https://github.com/byte5ai/idaria/compare/v0.79.1...v0.79.2
[0.79.1]: https://github.com/byte5ai/idaria/compare/v0.79.0...v0.79.1
[0.79.0]: https://github.com/byte5ai/idaria/compare/v0.78.0...v0.79.0
[0.78.0]: https://github.com/byte5ai/idaria/compare/v0.77.0...v0.78.0
[0.77.0]: https://github.com/byte5ai/idaria/compare/v0.76.0...v0.77.0
[0.76.0]: https://github.com/byte5ai/idaria/compare/v0.75.0...v0.76.0
[0.75.0]: https://github.com/byte5ai/idaria/compare/v0.74.2...v0.75.0
[0.74.2]: https://github.com/byte5ai/idaria/compare/v0.74.1...v0.74.2
[0.74.1]: https://github.com/byte5ai/idaria/compare/v0.74.0...v0.74.1
[0.74.0]: https://github.com/byte5ai/idaria/compare/v0.73.0...v0.74.0
[0.73.0]: https://github.com/byte5ai/idaria/compare/v0.72.0...v0.73.0
[0.72.0]: https://github.com/byte5ai/idaria/compare/v0.71.2...v0.72.0
[0.71.2]: https://github.com/byte5ai/idaria/compare/v0.71.1...v0.71.2
[0.71.1]: https://github.com/byte5ai/idaria/compare/v0.71.0...v0.71.1
[0.71.0]: https://github.com/byte5ai/idaria/compare/v0.70.2...v0.71.0
[0.70.2]: https://github.com/byte5ai/idaria/compare/v0.70.1...v0.70.2
[0.70.1]: https://github.com/byte5ai/idaria/compare/v0.70.0...v0.70.1
[0.70.0]: https://github.com/byte5ai/idaria/compare/v0.69.0...v0.70.0
[0.69.0]: https://github.com/byte5ai/idaria/compare/v0.68.5...v0.69.0
[0.68.5]: https://github.com/byte5ai/idaria/compare/v0.68.4...v0.68.5
[0.68.4]: https://github.com/byte5ai/idaria/compare/v0.68.3...v0.68.4
[0.68.3]: https://github.com/byte5ai/idaria/compare/v0.68.2...v0.68.3
[0.68.2]: https://github.com/byte5ai/idaria/compare/v0.68.1...v0.68.2
[0.68.1]: https://github.com/byte5ai/idaria/compare/v0.68.0...v0.68.1
[0.68.0]: https://github.com/byte5ai/idaria/compare/v0.67.2...v0.68.0
[0.67.2]: https://github.com/byte5ai/idaria/compare/v0.67.1...v0.67.2
[0.67.1]: https://github.com/byte5ai/idaria/compare/v0.67.0...v0.67.1
[0.67.0]: https://github.com/byte5ai/idaria/compare/v0.66.0...v0.67.0
[0.66.0]: https://github.com/byte5ai/idaria/compare/v0.65.0...v0.66.0
[0.65.0]: https://github.com/byte5ai/idaria/compare/v0.64.0...v0.65.0
[0.64.0]: https://github.com/byte5ai/idaria/compare/v0.63.0...v0.64.0
[0.63.0]: https://github.com/byte5ai/idaria/compare/v0.62.1...v0.63.0
[0.62.1]: https://github.com/byte5ai/idaria/compare/v0.62.0...v0.62.1
[0.62.0]: https://github.com/byte5ai/idaria/compare/v0.61.0...v0.62.0
[0.61.0]: https://github.com/byte5ai/idaria/compare/v0.60.0...v0.61.0
[0.60.0]: https://github.com/byte5ai/idaria/compare/v0.59.2...v0.60.0
[0.59.2]: https://github.com/byte5ai/idaria/compare/v0.59.1...v0.59.2
[0.59.1]: https://github.com/byte5ai/idaria/compare/v0.59.0...v0.59.1
[0.59.0]: https://github.com/byte5ai/idaria/compare/v0.58.3...v0.59.0
[0.58.3]: https://github.com/byte5ai/idaria/compare/v0.58.2...v0.58.3
[0.58.2]: https://github.com/byte5ai/idaria/compare/v0.58.1...v0.58.2
[0.58.1]: https://github.com/byte5ai/idaria/compare/v0.58.0...v0.58.1
[0.58.0]: https://github.com/byte5ai/idaria/compare/v0.57.1...v0.58.0
[0.57.1]: https://github.com/byte5ai/idaria/compare/v0.57.0...v0.57.1
[0.57.0]: https://github.com/byte5ai/idaria/compare/v0.56.0...v0.57.0
[0.56.0]: https://github.com/byte5ai/idaria/compare/v0.55.3...v0.56.0
[0.55.3]: https://github.com/byte5ai/idaria/compare/v0.55.2...v0.55.3
[0.55.2]: https://github.com/byte5ai/idaria/compare/v0.55.1...v0.55.2
[0.55.1]: https://github.com/byte5ai/idaria/compare/v0.55.0...v0.55.1
[0.55.0]: https://github.com/byte5ai/idaria/compare/v0.54.0...v0.55.0
[0.54.0]: https://github.com/byte5ai/idaria/compare/v0.53.0...v0.54.0
[0.53.0]: https://github.com/byte5ai/idaria/compare/v0.52.3...v0.53.0
[0.52.3]: https://github.com/byte5ai/idaria/compare/v0.52.2...v0.52.3
[0.52.2]: https://github.com/byte5ai/idaria/compare/v0.52.1...v0.52.2
[0.52.1]: https://github.com/byte5ai/idaria/compare/v0.52.0...v0.52.1
[0.52.0]: https://github.com/byte5ai/idaria/compare/v0.51.0...v0.52.0
[0.51.0]: https://github.com/byte5ai/idaria/compare/v0.50.1...v0.51.0
[0.50.1]: https://github.com/byte5ai/idaria/compare/v0.50.0...v0.50.1
[0.50.0]: https://github.com/byte5ai/idaria/compare/v0.49.0...v0.50.0
[0.49.0]: https://github.com/byte5ai/idaria/compare/v0.48.0...v0.49.0
[0.48.0]: https://github.com/byte5ai/idaria/compare/v0.47.0...v0.48.0
[0.47.0]: https://github.com/byte5ai/idaria/compare/v0.46.1...v0.47.0
[0.46.1]: https://github.com/byte5ai/idaria/compare/v0.46.0...v0.46.1
[0.46.0]: https://github.com/byte5ai/idaria/compare/v0.45.0...v0.46.0
[0.45.0]: https://github.com/byte5ai/idaria/compare/v0.44.0...v0.45.0
[0.44.0]: https://github.com/byte5ai/idaria/compare/v0.43.1...v0.44.0
[0.43.1]: https://github.com/byte5ai/idaria/compare/v0.43.0...v0.43.1
[0.43.0]: https://github.com/byte5ai/idaria/compare/v0.42.0...v0.43.0
[0.42.0]: https://github.com/byte5ai/idaria/compare/v0.41.0...v0.42.0
[0.41.0]: https://github.com/byte5ai/idaria/compare/v0.40.0...v0.41.0
[0.40.0]: https://github.com/byte5ai/idaria/compare/v0.39.0...v0.40.0
[0.39.0]: https://github.com/byte5ai/idaria/compare/v0.38.0...v0.39.0
[0.38.0]: https://github.com/byte5ai/idaria/compare/v0.37.3...v0.38.0
[0.37.3]: https://github.com/byte5ai/idaria/compare/v0.37.2...v0.37.3
[0.37.2]: https://github.com/byte5ai/idaria/compare/v0.37.1...v0.37.2
[0.37.1]: https://github.com/byte5ai/idaria/compare/v0.37.0...v0.37.1
[0.37.0]: https://github.com/byte5ai/idaria/compare/v0.36.0...v0.37.0
[0.36.0]: https://github.com/byte5ai/idaria/compare/v0.35.1...v0.36.0
[0.35.1]: https://github.com/byte5ai/idaria/compare/v0.35.0...v0.35.1
[0.35.0]: https://github.com/byte5ai/idaria/compare/v0.34.0...v0.35.0
[0.34.0]: https://github.com/byte5ai/idaria/compare/v0.33.2...v0.34.0
[0.33.2]: https://github.com/byte5ai/idaria/compare/v0.33.1...v0.33.2
[0.33.1]: https://github.com/byte5ai/idaria/compare/v0.33.0...v0.33.1
[0.33.0]: https://github.com/byte5ai/idaria/compare/v0.32.0...v0.33.0
[0.32.0]: https://github.com/byte5ai/idaria/compare/v0.31.0...v0.32.0
[0.31.0]: https://github.com/byte5ai/idaria/compare/v0.30.0...v0.31.0
[0.30.0]: https://github.com/byte5ai/idaria/compare/v0.29.0...v0.30.0
[0.29.0]: https://github.com/byte5ai/idaria/compare/v0.28.0...v0.29.0
[0.28.0]: https://github.com/byte5ai/idaria/compare/v0.27.1...v0.28.0
[0.27.1]: https://github.com/byte5ai/idaria/compare/v0.27.0...v0.27.1
[0.27.0]: https://github.com/byte5ai/idaria/compare/v0.26.0...v0.27.0
[0.26.0]: https://github.com/byte5ai/idaria/compare/v0.25.2...v0.26.0
[0.25.2]: https://github.com/byte5ai/idaria/compare/v0.25.1...v0.25.2
[0.25.1]: https://github.com/byte5ai/idaria/compare/v0.25.0...v0.25.1
[0.25.0]: https://github.com/byte5ai/idaria/compare/v0.24.1...v0.25.0
[0.24.1]: https://github.com/byte5ai/idaria/compare/v0.24.0...v0.24.1
[0.24.0]: https://github.com/byte5ai/idaria/compare/v0.23.0...v0.24.0
[0.23.0]: https://github.com/byte5ai/idaria/compare/v0.22.0...v0.23.0
[0.22.0]: https://github.com/byte5ai/idaria/compare/v0.21.0...v0.22.0
[0.21.0]: https://github.com/byte5ai/idaria/compare/v0.20.0...v0.21.0
[0.20.0]: https://github.com/byte5ai/idaria/compare/v0.19.0...v0.20.0
[0.19.0]: https://github.com/byte5ai/idaria/compare/v0.18.0...v0.19.0
[0.18.0]: https://github.com/byte5ai/idaria/compare/v0.17.1...v0.18.0
[0.17.1]: https://github.com/byte5ai/idaria/compare/v0.17.0...v0.17.1
[0.17.0]: https://github.com/byte5ai/idaria/compare/v0.16.2...v0.17.0
[0.16.2]: https://github.com/byte5ai/idaria/compare/v0.16.1...v0.16.2
[0.16.1]: https://github.com/byte5ai/idaria/compare/v0.16.0...v0.16.1
[0.16.0]: https://github.com/byte5ai/idaria/compare/v0.15.0...v0.16.0
[0.15.0]: https://github.com/byte5ai/idaria/compare/v0.14.0...v0.15.0
[0.14.0]: https://github.com/byte5ai/idaria/compare/v0.13.2...v0.14.0
[0.13.2]: https://github.com/byte5ai/idaria/compare/v0.13.1...v0.13.2
[0.13.1]: https://github.com/byte5ai/idaria/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/byte5ai/idaria/compare/v0.12.1...v0.13.0
[0.12.1]: https://github.com/byte5ai/idaria/compare/v0.12.0...v0.12.1
[0.12.0]: https://github.com/byte5ai/idaria/compare/v0.11.1...v0.12.0
[0.11.1]: https://github.com/byte5ai/idaria/compare/v0.11.0...v0.11.1
[0.11.0]: https://github.com/byte5ai/idaria/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/byte5ai/idaria/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/byte5ai/idaria/compare/v0.8.2...v0.9.0
[0.8.2]: https://github.com/byte5ai/idaria/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/byte5ai/idaria/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/byte5ai/idaria/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/byte5ai/idaria/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/byte5ai/idaria/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/byte5ai/idaria/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/byte5ai/idaria/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/byte5ai/idaria/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/byte5ai/idaria/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/byte5ai/idaria/compare/v0.3.8...v0.4.0
[0.3.8]: https://github.com/byte5ai/idaria/compare/v0.3.7...v0.3.8
[0.3.7]: https://github.com/byte5ai/idaria/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/byte5ai/idaria/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/byte5ai/idaria/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/byte5ai/idaria/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/byte5ai/idaria/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/byte5ai/idaria/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/byte5ai/idaria/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/byte5ai/idaria/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/byte5ai/idaria/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/byte5ai/idaria/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/byte5ai/idaria/releases/tag/v0.1.0
