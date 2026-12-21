# Privacy — rules (AI disclosure, privacy posture, the org clamp)

<!-- Part 1 of the privacy spec; the parts are privacy.md and the files privacy-*.md beside it. "Tested by:" lists
the tests that check a rule (`<file> › <test>`, several tests of one file separated by " · "); "none" is the
backlog of #2768. Test files are under `kernel/` unless named otherwise. -->

**Code:** `…/harness-channel-sdk/src/aiDisclosure.ts`, `…/harness-agent-runtime/src/aiDisclosurePosture.ts`,
`kernel/src/health/disclosureHealth.ts`, `…/plugin-api/src/privacyMode.ts`, `kernel/src/plugins/privacyPosture.ts`,
`…/harness-agent-runtime/src/{privacyBypassResolver,mcpPrivacyBypass}.ts`, `…/harness-agent-runtime-extras/src/jobPrivacy.ts`
**Decisions:** [ADR-0089](../adr/0089-ai-disclosure-in-the-outgoing-contract.md) AI disclosure, [ADR-0092](../adr/0092-privacy-postures-bypass-and-org-clamp.md) privacy posture

## AI disclosure

<a id="prv-1"></a>**PRV-1** — Whether and at which level a turn is marked as AI-generated is resolved behind the model
(`resolveTurnDisclosure`), from the administrator setup only: nothing the assistant identity, personality override or system
prompt says can suppress or reword the marking (the agent's own name is woven into the line text). Two redundant
carriers: the structured field `SemanticAnswer.aiDisclosure` on every answer (unfolded and NO_REPLY ones included,
streaming and non-streaming alike), and a line folded into `SemanticAnswer.text`. At the default frequency the line is
folded on the first turn of a scope; with no scope, no seen-store or a throwing store it is folded; the other frequencies
are [PRV-34](privacy-runtime.md#prv-34). Default on: level `standard`, source `default`. `off` counts only when
its source is `admin` (otherwise the shipped default applies), and then neither line nor field is sent. The administrator
note follows the line as its own paragraph and never replaces it; with the marking off there is no note. `/health`
reports the resolved level per channel (levels, sources, booleans; a deviation does not change the status); boot warns
only on a deviation from the default. Per-channel overrides apply only where a turn carries a `channelKind` (`teams`,
`telegram`, `slack`, `api`); an override for `email` or `web` is accepted and shown as not effective; precedence
override > global level > shipped default. The line's language follows [PRV-26](privacy-attachments.md#prv-26). Accepted: the kernel cannot force a
third-party connector to render `text` unchanged.
*Source: ADR 0089.*
Tested by: `test/aiDisclosure644.test.ts` › appends the harness marking even when the assistant identity claims to be human · delivers the marking unchanged when a working mode is composed beneath a human assistant_identity · produces byte-identical marking on both paths for the same turn · folds the DE standard line with no configuration at all · defaults the level enum to standard · honours an administrator off — neither marking nor note is delivered · off removes everything: no line, no structured field · folds the note AFTER the marking line, as its own paragraph · emits no note when the marking is off · appends the administrator note after the marking on a real turn · documents the limitation: a web/email override is inert · applies a per-channel override over the global standard on a resolvable channel (telegram) · applies a per-channel override on an API turn
Tested by: `test/aiDisclosure.test.ts` › the structured field rides EVERY turn, even when the line is not folded · the streaming `done` event carries the same marker as the non-streaming path · folds when the scope is undeterminable: no scope, or no store · folds when the seen-store throws · folds on the first turn of a scope, suppresses it thereafter · AC3: opting in with a scope but no seen-store folds · the shipping default is standard + active + source:default · AC1: with no configuration at all, the answer carries the marking in text · AC2: an off that is not administrator-sourced is refused · AC2: off is honoured only through explicit administrator configuration
Tested by: `test/aiDisclosurePosture.test.ts` › is quiet at the delivered state: no deviation, no boot warning · reports a per-channel override as a deviation and warns at boot · treats a global level change as a deviation on every channel · never exposes the assistant name or the administrator note · does not report an unreadable posture as the delivered state · says so when an override cannot fire yet instead of implying it does · resolves a channel level with override > global > shipped precedence

<a id="prv-2"></a>**PRV-2** — Machine-readable marks are static, with no timestamp, turn id or model id: `.docx` custom
properties (`AIGenerated`, `Generator`, `ProvenanceStandard`), `.xlsx` core properties, a PNG `iTXt` chunk. The chat
API sets `X-AI-Generated: true` when it flushes headers, before the turn runs, and stamps `provenance` on `done`. Public
MCP results carry `_meta` provenance and the endpoint sets the provenance header on every response. Accepted: plain text
in Teams, Slack, Telegram and WhatsApp carries no machine-readable mark; `.xlsx` is marked more coarsely; files say
`AIGenerated`, envelopes `aiGenerated`.
*Source: ADR 0089.*
Tested by: `test/office.test.ts` › carries AI-Act provenance in the core properties · carries AI-Act provenance in core + custom OOXML properties · is deterministic — output is independent of the wall clock
Tested by: `test/pngTextChunk.test.ts` › inserts an iTXt chunk carrying the provenance record · is deterministic: same input yields byte-identical output
Tested by: `test/channelApi/chatRouter.test.ts` › streams an NDJSON turn end-to-end for a valid key, and audits the call · audits status "error" — never "ok" — when the agent runtime throws mid-turn
Tested by: `test/publicMcp/publicMcpEndpoint.e2e.test.ts` › carries the provenance marker in the tools/call result _meta · sets the AI-Act provenance header on every response, including tools/list

## Privacy posture and bypass

<a id="prv-3"></a>**PRV-3** — Every non-channel plugin gets the kernel-synthetic setup fields `_privacy_mode`
(`shielded` | `bypass` | `per_tool`, default `shielded`, not required) and `_privacy_bypass_scopes` (tool names, used only
for `per_tool`). Labels, choices, help and recommendation introductions ship in German and English.
`resolveEffectivePrivacyMode` is the one pure resolver: unset or unknown → `shielded`; `bypass` → every
tool; `per_tool` → only listed tool names; `IDARIA_PRIVACY_FORCE_SHIELDED` exactly `"true"` → always `shielded`; an
unknown mode is refused on write. An MCP server's `privacyBypass` flag is read live per dispatch through the same
resolver. The owner decides: a kernel-registered tool follows the plugin that registered it; an ownerless native or
domain tool (`memory`, `query_dataset`, `mcp.*`) is never bypassed; another agent's domain tool follows that agent; a
helper's setting covers only its own toolkit tools. A bypassed dispatch is recorded in the turn's privacy evidence (reason
`operator_setting`; a throwing record still applies the bypass) and the turn is stored `unprotected`.
`agents.privacy_profile` (`strict` | `default`) is metadata no runtime path reads (a change is never a rebuild);
enforcing it needs a new decision and a change of this rule. Accepted: without the clamp
an instance with no privacy provider masks nothing and runs (`shield_active: false`); a bypassed tool's returned
`Error:` text reaches the model.
*Source: ADR 0092.*
Tested by: `test/installServicePrivacyMode.test.ts` › injects _privacy_mode + _privacy_bypass_scopes for integration kind · _privacy_mode is enum/shielded-by-default, not required · skips injection for channel-kind plugins
Tested by: `test/privacyV4Bypass.test.ts` › defaults to shielded when no mode is stored · honors stored bypass for every tool name · per_tool: bypass iff tool name is in the array whitelist · falls back to shielded on garbage stored modes · FORCE_SHIELDED only triggers on the literal string "true" · accumulates entries and emits them on finalizeTurn · co-exists with internToolResultV4: receipt carries both counts and bypassed list
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › refuses an unknown privacy mode and keeps the stored one
Tested by: `test/agentRuntime/mcpKgIngestPrivacyClamp.test.ts` › control — without the clamp the bypassed server still stores its raw result
Tested by: `test/privacyFollowups1507.test.ts` › bypasses the owner's helper toolkit tools · keeps an ownerless kernel tool guarded whatever the helper owner says · keeps another agent's domain tool on that agent's own setting · keeps a plugin-registered kernel tool on its plugin's setting
Tested by: `test/privacyReceiptTruthfulness.test.ts` › the handle stamps the turn flag on the receipt · a shielded turn carries no flag
Tested by: `test/privacyProfileInert.test.ts` › a privacy_profile-only change is a metadata update, not a rebuild · privacy_profile never appears in a rebuild reason

<a id="prv-4"></a>**PRV-4** — The org clamp `IDARIA_PRIVACY_FORCE_SHIELDED=true` makes every plugin, tool and MCP server
`shielded`, and MCP-to-graph ingestion stores only the value-free digest. It fails closed: uninstalling the last
`privacy.redact@1` provider is `409 install.privacy_shield_required`; a turn without a running provider is refused before
the inbound screener or the model see it (`PrivacyShieldRequiredError`, bilingual answer); the builder preview chat is
refused before anything is stored or sent (`builder.privacy_shield_required`, read per turn); memory jobs outside a turn
skip the run when no shield runs or the lookup throws. A subscription-CLI turn that must be shielded (an installed shield,
or the clamp) and has neither its own privacy handle nor a calling turn's is refused before the child is spawned
(logged as clamp or as guard; a throwing shield check counts as active); with a handle it runs masked. Exception: an
admin job's CLI helper (Builder agent, preview chat) is refused only under the clamp; with only a shield installed
it runs unmasked ([BLD-27](builder-plugin-builder.md#bld-27)). Under the clamp the instance still boots and idaria Admin works, so the shield can be repaired. The
posture is reported on the session-gated `GET /api/v1/admin/runtime/privacy-posture` (`force_shielded`, `shield_active`,
`name_detector`, null while the shield is off), not on `/health`. The public MCP endpoint applies no bypass and serves no
intern-exempt tool, no tool with exempt operations and no field-exempt tool, except the file producers (`render_diagram`,
`create_xlsx`, `create_docx`) behind a per-result check.
*Source: ADR 0092; ADR 0195; ADR 0197; ADR 0271.*
Tested by: `test/privacyV4Bypass.test.ts` › IDARIA_PRIVACY_FORCE_SHIELDED overrides bypass back to shielded
Tested by: `test/privacyFollowups1507.test.ts` › honours the org clamp on every path · refuses with 409 install.privacy_shield_required and keeps the plugin · allows it without the policy, for a second provider, and for other plugins
Tested by: `test/agentRuntime/mcpKgIngestPrivacyClamp.test.ts` › stores only the value-free digest for a bypassed server while the clamp is set
Tested by: none for the admin-job CLI sub-agent exception
Tested by: `test/privacyResidualLeaksN15.test.ts` › refuses a turn without a running provider; the model never runs · refuses a streamed turn the same way · runs the turn as before without the policy · refuses every subscription-CLI turn under the policy, before any spawn · words the refusal in the turn language and tells the administrator why · memory jobs refuse outside a turn without a guard under the policy
Tested by: `test/cliPrivacyShieldRefusal.test.ts` › is refused before any spawn and logs the guard as the cause · fails closed when the guard check throws
Tested by: `test/cliBridge/cliPrivacyMasking.test.ts` › refuses a shielded turn that gets no handle (fail closed) · refuses when building the handle throws
Tested by: `test/privacyPreexistingLeaksN16.test.ts` › refuses before the draft is touched or a model resolved · refuses under IDARIA_PRIVACY_FORCE_SHIELDED with no guard running
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › reports an active shield and its provider · reports the org clamp exactly when the dispatch hook applies it · reports the shield as off once the shield is uninstalled · reports the name detector state of the running shield
Tested by: `test/publicMcp/publicMcpPrivacyGate.test.ts` › keeps the administrator bypass off and serves no tool-error text
Tested by: `test/privacyInternPolicy.test.ts` › never serves intern-exempt tools or tools with exempt operations · serves the file producers behind the per-result check · keeps a field-exempt tool off the public MCP endpoint
Tested by: none for "under the clamp the instance still boots"

## Disclosure setup and posture writes

<a id="prv-45"></a>**PRV-45** — The disclosure setup is plugin setup of the agent runtime, not env (`resolveAiDisclosureSetup`):
`ai_disclosure_level` (`standard` | `concise` | `off`), `ai_disclosure_level_overrides` (`"telegram=concise,web=off"`),
`ai_disclosure_locale`, `ai_disclosure_assistant_name`, `ai_disclosure_admin_note`, `ai_disclosure_frequency`,
`ai_disclosure_pause_minutes` (a number ≥ 1, floored). With none set the result is the shipped default; once any valid value is set the
whole setup is administrator-sourced and an unset level stays `standard`. An unknown level counts as unset; an override entry
with an unknown channel kind or level is dropped with a warning naming it. A public API turn (user ref `key:<uuid>`) has
channel kind `api`, so `api` overrides apply.
*Source: ADR 0089.*
Tested by: `test/aiDisclosure644.test.ts` › exposes all five disclosure knobs with the right types · returns undefined only for a legitimate administrator off (AC2) · #1107 — applies a per-channel override on an API turn (api now carries a channelKind)
Tested by: none for the dropped override entry and its warning

<a id="prv-46"></a>**PRV-46** — `PATCH /api/v1/admin/runtime/installed/:id/config` validates the two privacy keys
(`checkPrivacyConfigValue`): `_privacy_mode` must be a known mode (`guarded` is refused by name) and
`_privacy_bypass_scopes` a string or a list of strings, stored as the parsed `string[]` the dispatch hook reads; anything
else is `400 runtime.invalid_config` and the stored value stays; `null` clears a key. A change of either key is audited
`plugin.privacy_change` with the privacy settings before and after only (best-effort, a failed audit write does not fail
the save). The posture route answers `{ shield_active, force_shielded, provider_ids, name_detector }` plus the
field-classification counts ([PRV-54](privacy-classification.md#prv-54)); `force_shielded` compares exactly like the
dispatch hook.
*Source: ADR 0092.*
Tested by: `test/runtimePrivacyPostureRoute.test.ts` › stores a comma-separated scope list as the list the dispatch hook bypasses · refuses a scope value that is not a string or a list of strings · refuses an unknown privacy mode and keeps the stored one · still clears a privacy key with null · records privacy and other config changes separately, with no arbitrary config values · reports an active shield and its provider · reports the org clamp exactly when the dispatch hook applies it

<a id="prv-47"></a>**PRV-47** — A turn refused under the clamp ([PRV-4](#prv-4)) runs no model call, fires no turn hook and
replays no parked MCP input; the fact check treats its answer as a privacy refusal.
*Source: ADR 0092.*
Tested by: `test/privacyResidualLeaksN15.test.ts` › refuses a turn without a running provider; the model never runs
Tested by: none for the parked MCP input replay

<a id="prv-58"></a>**PRV-58** — MCP-to-graph ingestion (`kgIngest`) decides the bypass through `isMcpServerBypassInForce`
(the server's `privacyBypass` flag through `resolveEffectivePrivacyMode`): while the bypass is in force it stores up to
8,000 characters of the raw result, which later turns can recall and embedding providers embed; otherwise only the
value-free digest (`mcpObservationDigest`).
*Source: ADR 0092.*
Tested by: `test/agentRuntime/mcpKgIngestPrivacyClamp.test.ts` › control — without the clamp the bypassed server still stores its raw result · stores only the value-free digest for a bypassed server while the clamp is set
Tested by: none for the 8,000-character cap
