# Builder — rules (the Plugin Builder)

<!-- Part 2 of the builder spec; see builder.md for the list of parts. -->

**Code:** `kernel/src/plugins/builder`, `kernel/src/routes/builder*.ts`,
`kernel/assets/boilerplate/{integration,tool}`
**Decisions:** [ADR-0014](../adr/0014-plugins-are-only-the-delivery-form.md) plugins are only the
delivery form, [ADR-0411](../adr/0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)
plugins run in the kernel process, [ADR-0058](../adr/0058-builder-drafts-owner-scoped-and-installed-through-the-upload-ingest.md)
drafts are owner-scoped and installed through the upload ingest

## Specs, slots and templates

<a id="bld-18"></a>**BLD-18** — A draft is data: an `AgentSpec` (Zod, JSON) and a map of slots; the model
changes them only through `patch_spec` (RFC 6902 add, replace, remove) and `fill_slot`, the administrator's editor
writes the same two fields, and both emit on one `SpecEventBus`. Templates live in
`kernel/assets/boilerplate/<id>/` with a `template.yaml` (`slots[]`, `placeholders`, `skip_files`), the
id equal to the directory, registered at boot; today `integration` and `tool`. The model writes only regions
`template.yaml` declares as slots; `registerTools.ts`, `index.ts`, `types.ts`, `tsconfig.json` and
`scripts/build-zip.mjs` have none. `template` picks the layout, `kind`
the manifest kind (unset: `integration` when the spec has a
`depends_on` entry, an OAuth provider or a `secret`/`oauth` setup field, else `tool`);
only `integration` and `tool` are allowed and `RETIRED_SPEC_KEYS` (`skill`, `persona`, `personality`, `quality`) are
stripped; the Builder makes capability plugins only. The boilerplate `CLAUDE.md` is appended to the builder
prompt.
*Source: ADR 0064.*

<a id="bld-19"></a>**BLD-19** — Codegen is mechanical and fails loud: slot text replaces the body between
`// #region builder:<key>` and `// #endregion`; `{{TOKEN}}` placeholders resolve from the spec; capabilities,
`depends_on` and `permissions.network.outbound` are written through the YAML AST; a missing required slot,
a slot without its marker or a leftover `{{TOKEN}}` is an error (`missing_required_slot`, `missing_marker`,
`placeholder_residue`). `plugin-imports`, `external-reads-*` and `ui-routes-*` are synthesised from the spec.
Setup fields may carry `label_localized`, `help_localized` and `enum_labels` in English and German; codegen
always emits the bilingual shape (copying single-language text, deriving missing labels from keys); a spec
PATCH may carry the last-read setup array and is refused `409 builder.setup_fields_changed` when it changed.
Generated slot code must not import `@idaria/plugin-api` or `@idaria/channel-sdk` (`IMPORT_FORBIDDEN` before
`tsc`); the Builder reads both reference plugins, both boilerplates and installed integrations through
`read_reference` / `list_references`, refreshed per turn. Accepted: what a template has no field for cannot
be generated; historical names (`AgentSpec`, `@idaria/agent-<slug>`) stay.
*Source: ADR 0064; ADR 0239; ADR 0060.*

## Gates, loops and turns

<a id="bld-20"></a>**BLD-20** — `fill_slot` saves the slot, then runs codegen → import check → `tsc --noEmit`
under one mutex per draft and returns the errors in the same result; `workspaceImportResolver` refuses
unresolvable and forbidden imports first. A `patch_spec` that removes entries from `tools`, `setup_fields`,
`depends_on` or `network.outbound` is rejected unless the administrator's latest message names the removed id
(case-insensitive substring). The manifest linter rejects unknown or self-referencing `depends_on`, duplicate
or non-snake_case tool ids, wildcard or URL-shaped hosts, duplicate setup keys and reserved ids. Caps: 20
model iterations, 8 consecutive slot type-check failures, 15 minutes per turn. AutoFix is opt-in
(`builder_settings.auto_fix_enabled`, default `false`): one synthetic turn per failed build or smoke, deduped
only by a real `buildN`; the key is released on every non-firing return; the same fingerprint 3 times
(`MAX_IDENTICAL_ATTEMPTS`) emits `stopped_loop` and switches AutoFix off.
*Source: ADR 0056; ADR 0230.*

<a id="bld-21"></a>**BLD-21** — `POST /drafts/:id/turn` streams NDJSON with monotonic frame ids; a client
disconnect does not cancel the turn. Frames are kept per turn (1,024 events, dropped 10 minutes after the
turn); `GET /drafts/:id/turn/:turnId/resume?since=N` replays and continues (heartbeats not recorded). The
spec event stream (`GET /drafts/:id/events`, SSE) ends with its session and re-checks it on every heartbeat.
Mutating tools are audited in `builder_audit`, best effort; manual saves (`PATCH /drafts/:id/spec`, `/slot`) write the
draft and their `spec_edited` / `slot_edited` row in one SQLite transaction (`DraftStore.updateWithAudit`, ADR 0482; a
slot save merges its slot into the slot map read in that transaction, so a save of another slot in between is kept),
coalesced into the latest event of the same owner's draft when the next edit has the same action and slot
within two seconds of the last (counts summed or bytes replaced, no spec values or source stored; an
intervening event starts a new burst; agent events append). A choice card offers options, a free answer
and dismissal, only to the draft owner (others 404), who sends `{ value }`, `{ answer }` (1–2,000 characters
after trimming) or `{ cancel: true }` to `POST /drafts/:id/clarifying-question/:choiceId` (else `400
builder.clarifying_question_invalid_value`); the tool gets free text as `answer`, apart from a button's `value`. It expires after
five minutes, and a timeout, dismissal or Stop wakes the tool and closes the card in other tabs; actions that
need confirmation keep their own step. Accepted: the intent check is a substring match; ring buffer, choices,
AutoFix state and last build status are in memory and single-process.
*Source: ADR 0056; ADR 0235; ADR 0245.*

## Builds

<a id="bld-22"></a>**BLD-22** — One build template at `data/builder/build-template/node_modules`: npm
dependencies from the boilerplate `package.json`, installed once (`npm install --omit=dev`, 120 s), workspace
packages symlinked, a content hash making the boot step a no-op; service-type packages of active
integrations are linked at activation and reconciled at boot. Each build writes the codegen files to a
staging directory under `data/builder/staging/` (always removed afterwards) and spawns `node
scripts/build-zip.mjs` there (45 s, 2 MB caps on stdout and stderr, an `AbortSignal`); the slot check calls
`tsc` directly (`--noEmit`, 30 s). A `tsc` failure is a result, not an exception. One `BuildQueue`: FIFO,
concurrency 3, coalescing per key (a new entry aborts the queued or running one; key = draft id); install
and manual rebuild use `<draftId>:install`, so the 2 s debounced preview rebuild cannot cancel them;
`drain(timeoutMs)` ends builds on shutdown; the first preview build waits for the template. Failure codes:
`tsc`, `zip_missing`, `package_json_missing`, `timeout`, `abort`, `spawn`, `unknown`; pipeline errors
`draft_not_found`, `spec_invalid`, `codegen_failed`, `template_not_ready`, `staging_failed`. Accepted: the
build child inherits the kernel's environment and file system (acceptable only because it runs the fixed
script and `tsc`, never slot code); one shared dependency set; queue state in memory.
*Source: ADR 0057.*

<a id="bld-23"></a>**BLD-23** — `warmPreview()` is the one code path that builds, activates and emits
`build_status` for a preview on the bus. `building` is emitted only when a build starts; every `failed` once,
with `buildN` when one exists and a stable `reason` (a build failure, a pipeline code, `preview_failed`,
`activate_failed:<code>`); the activation message stays server-side. A missing test secret
(`PreviewSetupValueMissingError`) keeps the build `ok` with `missingSetupKey`; chat and refresh then answer
`409 builder.preview_secret_missing`. A stale result is neither recorded nor emitted; a green last build on a
cold cache reads `{ phase: 'ok', warm: false }`; saving or clearing test secrets schedules a rebuild. The preview
chat stream follows the same rules: it says `building` only when `warmPreview()` starts a build (a cache hit goes
straight to `ok`), and its `failed` frame carries `buildN` when one exists. Accepted: the administrator sees `activate_failed:unknown` without the
message; after a restart the status is `idle` until the next build.
*Source: ADR 0230.*

<a id="bld-24"></a>**BLD-24** — Runtime smoke after a successful build, on its own stub activation of the
fresh ZIP (every setup value `'smoke-test'`, `ctx.smokeMode === true`, directory `<draft>-<rev>-smoke`,
closed after; the warm preview and its secrets are never used): per tool 10 s, input built from the
schema the plugin registered; `ok`, `auth_rejected` (the handler ran and upstream refused: 401/403 on the
error, its `response` or `cause`, else an HTTP-shaped message) and `skipped` pass; `validation_failed`,
`threw` and `timeout` fail; admin routes are probed. A tool with `side_effects: 'write'` is skipped; all
skipped is `ok` with `writes_skipped`. A cache hit builds and smokes nothing; dedup per `(draft, rev)`.
Accepted: smoke proves "does not crash"; an undeclared writing tool can write through live kernel services;
an HTTP-shaped message passes.
*Source: ADR 0232; ADR 0056.*

## Drafts, previews and publish

<a id="bld-25"></a>**BLD-25** — Drafts live in better-sqlite3 (WAL) at `data/builder/drafts.db`, schema 4
with in-code migrations. Every route-facing draft read and write is scoped to the session's e-mail; another
administrator gets `404 builder.draft_not_found`, also on resume and event routes. Internal cross-owner reads exist
only for profiles and the purge; every `/api/v1/profiles/:id` route re-checks the owner when the id is a draft,
soft-deleted drafts included, and answers another administrator with its route family's 404
(`profile_snapshot.not_found`, `profile_storage.not_found` for agent.md and knowledge, `profiles.not_found`); a failed
owner lookup refuses. Accepted (ADR 0058): a draft removed from the store leaves its snapshots, agent.md and
knowledge without an owner, and they then read like a bootstrap profile's. Deletion is
soft (`deleted_at`). At most 50 active drafts per administrator, a warning from 40 (published count, soft-deleted
not). Statuses `draft`, `published`, `archived`; after install a draft pins `published_agent_id`. Edit is a
clone (`POST /drafts/from-installed/:agentId` copies the administrator's own source draft in one SQLite transaction,
`DraftStore.createWith`, so a failed copy leaves no empty draft; none: `404 source_not_found`; at the cap `409
quota_exceeded`); republishing needs a version bump. A save is mirrored
into profile storage without failing the save. Accepted: single owner; the owner key is the e-mail; a local
SQLite file binds the Builder to one instance per volume; two clones publish independently.
Tested by: `test/profilesSnapshotsRouter.test.ts` › #2819: another administrator's draft id answers 404 on snapshot create, list, get, download and mark-ready · #2819: a soft-deleted draft of another administrator stays theirs, on every /:id route
*Source: ADR 0058.*

<a id="bld-26"></a>**BLD-26** — A preview activates the built ZIP in the kernel process with a preview
context: registered tools stay on the preview handle and never reach the kernel registry, jobs are captured
and not scheduled, routes are captured for the smoke and are not mounted in the kernel (a warm draft's declared
`ui_routes` are served only through the preview endpoint, which runs the captured routers; the preview context has no
`accessScopes`, so a `ui_route` with an `access_scope` is not registered, and a draft whose only routes are scoped gets
502 `builder.preview_capture_missing`), and the package is not installed.
Setup values come from the draft, secrets from `PreviewSecretBuffer` (vault namespace
`core.builder-preview:<userEmail>:<draftId>`, dropped with the draft, on "clear all" and at logout); `ctx.memory`
is a map per activation; `ctx.http` exists only with declared outbound hosts or `web_scanner`. `ctx.services`
reads live services behind a gate: only declared capabilities and majors, never a pool or a raw model client;
an unreadable manifest declares nothing. An open preview's extract is an egress root of its own
(`preview:<agentId>#n`) with the draft's hosts and never model-provider access; other code under the previews
directory gets no network. One draft agent per draft (`agents.status = draft`, slug prefix
`builder-preview-` reserved, no grants), removed when the preview closes and swept at boot. Up to 3 previews
per user (LRU); extracts under `data/builder/.previews/`, wiped at boot; extraction limits 5,000 entries,
50 MB, 10 MB per file. Entry points `runTurn` and `runDirectTool`.
*Source: ADR 0059.*

<a id="bld-27"></a>**BLD-27** — A refused preview turn stores the user's entry with `status: 'declined'` and
streams `turn_declined` before completion; later turns leave declined entries out of the model input; entries
without a status stay readable and eligible for context. Each
preview turn runs with session scope `builder-preview:<draftId>`; telemetry counts each draft once across its
build and preview calls. The Builder agent and preview chat are admin jobs whose helpers run outside
the Privacy Shield; under `IDARIA_PRIVACY_FORCE_SHIELDED`, read per turn, the preview chat and a Builder agent turn
on either path (API key or CLI) are refused before anything is stored or runs (`builder.privacy_shield_required`), and a
CLI helper again before its spawn.
Accepted by the owner: draft and tool content reach the model unmasked on a shielded instance unless the org
policy is set. Accepted: draft code runs inside the kernel process with the kernel's privileges, and the
context is a contract for well-behaved code, not a boundary against hostile code (acceptable only because the
Builder is an admin tool running the administrator's own draft); the preview context is a second
`PluginContext` that needs every new accessor; test secrets survive restarts.
*Source: ADR 0236; ADR 0196; ADR 0059.*

<a id="bld-28"></a>**BLD-28** — Install is an upload: `installDraft` builds under its own key and hands the
ZIP to `PackageUploadService.ingest()`; there is no second path. The owner-scoped review (`GET
/drafts/:id/install/manifest`) shows the generated manifest with its permissions, the installed version's
manifest when available (and says when not), external reads and UI routes. `POST /drafts/:id/install` requires
that review (`400 builder.install_review_required` without one); it is bound to draft contents, installed version and
installed manifest (`builder.install_review_stale` otherwise). Self-extension installs through `installDraft` directly
and is not bound to this route's review. A downgrade needs explicit confirmation of plugin id, current and requested
version. Statuses: 404 `draft_not_found`; 409 `conflict`; 413 `too_large`; 422 `spec_invalid`,
`codegen_failed`, `build_failed`, `manifest_invalid`, `builder.activation_failed` (stored but not activated;
the draft's publish state is untouched), `builder.install_review_stale`; 500 `pipeline_failed`,
`ingest_failed`. Success says `activated: true`.
*Source: ADR 0058; ADR 0237.*
