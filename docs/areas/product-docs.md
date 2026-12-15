# Product, licence and documentation — rules

**Code:** `README.md`, `LICENSE`, `CITATION.cff`, `docs/`, `docs/readme-guidelines.md`,
`docs/trust-and-privacy.md`, `scripts/rebrand/`, `kernel/scripts/check-no-old-brand.mjs`,
`kernel/test/readmeShape.test.ts`, `kernel/test/docsClaimsGuard.test.ts`,
`kernel/test/adrIndexGuard.test.ts`
**Decisions:** [ADR-0002](../adr/0002-mit-license-for-oss-core.md) MIT licence for the open-source core,
[ADR-0362](../adr/0362-product-name-is-idaria.md) the product name is idaria,
[ADR-0451](../adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md) docs state what holds,
[ADR-0464](../adr/0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md) the glossary keeps
industry English and one word per thing,
[ADR-0465](../adr/0465-system-function-replaces-system-module-as-the-product-term.md) system function,
[ADR-0455](../adr/0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md) Konsultation and
Rückfrage, [ADR-0456](../adr/0456-moderator-replaces-facilitator-in-product-texts.md) moderator and
moderation, [ADR-0457](../adr/0457-blueprint-replaces-archetype-as-the-product-term.md) blueprint,
[ADR-0466](../adr/0466-an-agents-fixed-form-is-its-blueprint-in-code-schema-and-manifest.md) blueprint in code, [ADR-0467](../adr/0467-the-code-says-moderator-and-moderation.md) moderator and moderation in code, [ADR-0468](../adr/0468-the-privacy-shield-has-one-name-in-code-and-its-plugin-a-new-id.md) Privacy Shield names in code, [ADR-0469](../adr/0469-the-check-of-an-answer-is-the-fact-check-in-code-and-its-plugin-a-new-id.md) fact check in code, [ADR-0470](../adr/0470-an-agents-account-on-a-channel-is-its-bot-in-code.md) bot in code, [ADR-0471](../adr/0471-an-agents-question-to-a-person-is-a-clarifying-question-in-code.md) clarifying question in code, [ADR-0472](../adr/0472-how-an-mcp-server-is-signed-in-to-is-its-sign-in-mode.md) sign-in mode in code, [ADR-0473](../adr/0473-an-administrators-yes-to-a-risk-is-an-acknowledgement-in-code.md) acknowledgement in code, [ADR-0474](../adr/0474-what-the-store-is-fed-from-is-a-source-in-code.md) plugin source and MCP source in code, [ADR-0475](../adr/0475-the-fast-lane-is-spelled-fast-lane-in-code-its-plugin-keeps-its-id.md) fast lane in code, [ADR-0476](../adr/0476-the-person-who-runs-an-instance-is-the-admin-in-code.md) admin in code, [ADR-0477](../adr/0477-where-people-and-agents-talk-is-a-chat-in-code-and-schema.md) chat in code, [ADR-0478](../adr/0478-the-code-that-runs-an-agents-turns-is-the-agent-runtime.md) agent runtime in code

## Licence

<a id="doc-1"></a>**DOC-1** — The kernel is released under the MIT licence (`LICENSE`, `CITATION.cff`,
`kernel/package.json`). The kernel's licence does not dictate plugin licensing: each plugin
declares its own licence in its manifest (`identity.license`; a manifest without one is read as
`Unknown`).
*Source: ADR 0002.*

## Product name

<a id="doc-2"></a>**DOC-2** — The product is `idaria`. Prose, UI and docs write it lowercase, also at
the start of a sentence. Code identifiers follow their casing convention: `IDARIA_*` for env vars
and constants, `Idaria` inside PascalCase and camelCase identifiers.
*Source: ADR 0362.*

<!-- rebrand-keep:start -->
<a id="doc-3"></a>**DOC-3** — The rename from omadia is a hard cut without a compatibility window:
the kernel reads no old name. Renamed are env vars (`OMADIA_*` → `IDARIA_*`), the npm scope and
plugin ids (`@omadia/*` → `@idaria/*`; ids of the form `de.byte5.*` are unaffected), cookies
(`idaria_session`, `idaria_login_device`), webhook headers (`x-idaria-*`), the well-known path
`/.well-known/idaria-mcp-client`, mDNS `_idaria._tcp`, the MCP tool prefix `mcp__idaria__`,
browser storage keys, container images (`ghcr.io/byte5ai/idaria-*`), compose database, user and
network names, the desktop `appId` `ai.idaria.desktop`, the mobile id `ai.idaria.ui`, the domains
(`idaria.ai`, hub `hub.idaria.ai`) and the GitHub repositories (`byte5ai/idaria*`; the
organisation stays `byte5ai`). Not renamed: git history, tags, published releases, closed issues
and pull-request text, applied SQL migration files, and the side repositories `omadia-website`,
`omadia-byte5-plugins`, `omadia-deck`, `omadia-proof`, `omadia-pre-public-history`, `omadia-x`,
`omadia-strategist`, `omadia-monty-python`.
*Source: ADR 0362.*

<a id="doc-4"></a>**DOC-4** — Every existing instance was moved over by a one-time migration, run once per
instance: plugin ids in stored data, `plg_omadia_*` schemas, `omadia_plg_*` roles, renamed columns, the
installed-plugin registry and vault namespaces. All instances have run it, so the tool and its runbook are deleted
(last text in git history at `77df970a`, `scripts/rebrand/migrate-instance.mjs`); the kernel carries no code for it.
Accepted by the owner on 2026-12-14: an instance still on the old names cannot upgrade without that tool from history.
Database objects of earlier migrations are renamed by one new migration per series that owns
them (core `0126`, knowledge graph `0041`), because the core series runs before the
knowledge-graph series at boot. Rows of the evidence chain (`turn_receipts`, checkpoints, stream
heads, the anchor file) are never rewritten: they are hash-chained and signed, so the old plugin
ids stay in them as data.
*Source: ADR 0362.*

<a id="doc-5"></a>**DOC-5** — Constants that are inputs to signatures, key derivation or idempotency
keys of existing data keep the old name, each with a comment that says so and an exact-string
allowlist entry: `omadia-audit-checkpoint-v1` (signing domain of audit checkpoints),
`omadia/dataset-cell-encryption/v1` (key derivation of encrypted dataset cells),
`omadia/dataset-link-key/v1` (persisted link-key columns), `omadia-teams-app:` (hash input of the
stable Teams app id), and, in the Microsoft 365 integration plugin, `omadia-teams-publisher` (unique
name of the publisher app in the customer's Entra tenant).
*Source: ADR 0362.*
<!-- rebrand-keep:end -->

<a id="doc-6"></a>**DOC-6** — The Azure objects of an agent's Teams identity are found by name and
the names are immutable, so the name prefix is stored per Teams identity
(`agent_teams_identities.name_prefix`, core migration `0127`). Rows that existed when it ran keep
the old prefix, new rows get `idaria`, and a reset (which deletes the old objects) moves the row to
`idaria`. Resume and reset use the stored prefix.
*Source: ADR 0362.*

<a id="doc-7"></a>**DOC-7** — The CI gate `npm run check:old-brand` (`kernel/scripts/check-no-old-brand.mjs`,
job in `ci.yml`) fails on any tracked file that contains the old name outside the allowlist in
`scripts/rebrand/rebrand-exceptions.json` (ADR 0362's own file, applied and rename migrations, the
codemod, the kept constants, the deferred repository names) and outside `rebrand-keep:start` /
`rebrand-keep:end` blocks. The re-runnable codemod `scripts/rebrand/rebrand-idaria.mjs` is the
source of the rename and is reused for plugin repositories and open branches.
*Source: ADR 0362.*

## README and public claims

<a id="doc-8"></a>**DOC-8** — The root `README.md` is a landing page in this order: identity, visual
proof, capabilities, pitch video, quickstart, how it works, docs index, status, community, licence.
Each capability is one bold label linked to its doc, then one or two sentences that open with what
the reader gets, as an active verb. A default is written as an action ("Switch it on, and idaria
checks …"), not as a qualifier ("Opt-in."). Numbers appear only where they are true and sourced.
No em dash, no middle dot, no negation-reveal hook. The README links the trust page
(`docs/trust-and-privacy.md`) next to the capabilities. Accepted: a reader who wants the limits needs
one click more. The full rules are in `docs/readme-guidelines.md`.
*Source: ADR 0011 (rules 1–4, 6; Consequences).*

<a id="doc-9"></a>**DOC-9** — Defaults and limits live in `docs/trust-and-privacy.md`, install and
troubleshooting in `docs/getting-started.md`, cloud targets and production secrets in
`docs/deployment.md`. A change to a default or a limit updates the trust page; the README changes
only when its one-sentence claim changes.
*Source: ADR 0011 (rule 5).*

<a id="doc-10"></a>**DOC-10** — `kernel/test/readmeShape.test.ts` holds the README to at most 220
lines, prose paragraphs of at most 75 words, sentences of at most 40 words, table cells of at most
30 words, no fine-print markers, no em dash and no middle dot. Active verbs and outcome-first
wording are a review rule; no test judges them.
*Source: ADR 0011.*

<a id="doc-11"></a>**DOC-11** — `kernel/test/docsClaimsGuard.test.ts` ties public security claims
to the code: its positive checks read `docs/trust-and-privacy.md` and the area specs, and its retired-overclaim scan
covers the README, the trust page, `docs/architecture.md`, `docs/security-architecture.md`,
`CITATION.cff` and ADRs 0001 and 0005.
*Source: ADR 0011.*

## ADRs and area specs

<a id="doc-12"></a>**DOC-12** — Everything in `docs/` states what holds. Nothing there is a proposal,
a plan or a superseded text; proposals live in pull requests, issues and discussions, and merging
the pull request that adds or changes a doc makes it true. ADRs carry no status.
*Source: ADR 0451.*

<a id="doc-13"></a>**DOC-13** — An ADR records one decision in force: real alternatives with a lasting
trade-off, and at least one of cross-cutting, externally visible contract, hard to reverse,
security or privacy posture, accepted residual risk. A fix that chooses between real alternatives
gets one; a fix with one sensible solution does not. An ADR has at most 700 words and no file
paths or internal function or class names.
*Source: ADR 0451.*

<a id="doc-14"></a>**DOC-14** — A changed decision is edited in place under its number: the old
approach moves into "Considered Options" with the reason it lost, and "Changes" gets a line with
date, pull request and why. A decision that no longer holds is deleted, and `docs/adr/REDIRECTS.md`
names what replaced it.
*Source: ADR 0451.*

<a id="doc-15"></a>**DOC-15** — ADR numbers are permanent. Records that hold the same decision fold
into the lowest number; every number that leaves has a row in `docs/adr/REDIRECTS.md` with a link to
its last text in git history.
*Source: ADR 0451.*

<a id="doc-16"></a>**DOC-16** — Each area has one spec `docs/areas/<area>.md` of at most 4,000 words
(past that it splits into `<area>-<part>.md`), with numbered rules tied to the ADR they serve,
describing what the code does. A spec rule changes in the pull request that changes the code.
Loosening a security, privacy or auth rule also changes the ADR that records the posture;
tightening or clarifying one does not. Rule ids are never renumbered or reused.
*Source: ADR 0451.*

<a id="doc-17"></a>**DOC-17** — Before a task, read the area spec and the ADRs it lists. Git history
is history, not a source of rules.
*Source: ADR 0451.*

<a id="doc-18"></a>**DOC-18** — `kernel/test/adrIndexGuard.test.ts` enforces the shape: the
budgets, the index, that every ADR is linked from an area spec, and that every redirect resolves.
*Source: ADR 0451.*

<a id="doc-32"></a>**DOC-32** — Agents load the docs as context, so every file directly under `docs/` stays at or under
4,000 words and `AGENTS.md` at or under 1,500. Exempt are `CHANGELOG.md` (the fold writes it), `upgrading.md`
(the next release and the last two), `terminology.md`, and the public guides `creating-plugins.md` and
`teams-multi-agent-identities.md`. A topic past the budget goes into an area spec as rules, not into a longer file.
`kernel/test/adrIndexGuard.test.ts` enforces it.
*Source: ADR 0451.*

<a id="doc-19"></a>**DOC-19** — Every merge needs the approval of a code owner other than the author; the rules
are [CIP-14](ci-process.md#cip-14).
*Source: ADR 0451; ADR 0454.*

## Terminology

<a id="doc-24"></a>**DOC-24** — `docs/terminology.md` is the binding glossary for this repository and
every `idaria-*` sister repository: code comments and identifiers of new code, docs, specs, UI texts,
help, API descriptions, issues, pull requests, plugin manifests and marketing use its terms with its
meanings. Its German column is the term shown to German-speaking users, its English column the term of
the English UI and docs. English stays where the word is usual in the industry (Tool, Trigger, Secret,
Vault, Turn, Tenant, Provider, Kernel, Chat), in the German column too; one word has one meaning (the
sections "Split words" and "Retired terms"); the person who runs an instance is the administrator. A
definition changes together with `specs/2042-agents-as-virtual-employees/spec.md` and
`specs/2043-native-facilitators/spec.md`, in the same pull request. Issues, pull-request text and the
changelog are not rewritten. The English column is a proposal until the English UI texts are counted,
and the section "Open points" lists what is undecided: a text that needs one of those words keeps the
word it has.
*Source: ADR 0464.*

<a id="doc-25"></a>**DOC-25** — The order of a rename is glossary, then the UI texts (in
`byte5ai/idaria-admin`, with a pin bump here), then the code, one pull request per term, with an ADR
where a contract is touched (plugin-api, channel-sdk, manifest kinds, HTTP fields, migrations). The
glossary's column "Code name today" marks a code name that has not followed: `changes` (decided; none
today: the names of [DOC-30](#doc-30) and [DOC-31](#doc-31) are in the code), `open` (not decided: `receipt`
for the privacy evidence, `evidence` for the excerpt a fact check checks against, the folder `kernel/` and
the Builder's UI key `blueprint`), or no mark (the code name stays). Until a code name has
changed, new code uses the code name that exists, and prose (comments, docs, UI texts, manifest labels)
uses the product word. In a spec or ADR a retired word therefore appears only as a code name, in
backticks.
*Source: ADR 0464.*

<a id="doc-26"></a>**DOC-26** — "System function" / "Systemfunktion" names idaria's own infrastructure,
whether built into the kernel or delivered as a plugin; the store shows the plugin kind as "System", and
the base set of the instance default is the "Grundausstattung". "Erweiterung" and the plugin kind "Agent"
leave the store filter (the filter is in `byte5ai/idaria-admin`). The manifest kind is `system-function`
([PLG-131](plugin-platform.md#plg-131)). The rules written with the old word are unchanged, among
them [PLG-11](plugin-platform.md#plg-11) and [PLG-55](plugin-platform-tools.md#plg-55).
*Source: ADR 0465.*

<a id="doc-27"></a>**DOC-27** — "Konsultation" / "consultation" is one agent asking another agent;
"Rückfrage" / "clarifying question" is an agent asking the person. A text written between 2026-11-19 and
2026-12-11 that says "Rückfrage" for a consultation is read with its date. "Delegation" is not used: the
MCP setting is "Anmeldung als Nutzer" / "sign-in as the user". The code name `consultation` stays; the code says
`clarifyingQuestion` ([TRN-42](turn-pipeline-loop.md#trn-42)) and `signInMode` ([MCP-48](mcp-oauth.md#mcp-48)).
*Source: ADR 0455; ADR 0471; ADR 0472.*

<a id="doc-28"></a>**DOC-28** — Product texts say "moderator" and "moderation", and "session" / "Sitzung"
only for a part of a moderation. The code follows ([FAC-28](facilitators.md#fac-28)): the blueprint id is
`moderator`. The plugin id `@idaria/agent-facilitator`, its repository `idaria-agent-facilitator` and its
schema keep their names. The
spec directory `specs/2043-native-facilitators/` keeps its name. The acceptance matrix and the user texts
of `idaria-agent-facilitator` follow in that repository; the criteria numbers 1 to 64 do not change.
*Source: ADR 0456; ADR 0467.*

<a id="doc-29"></a>**DOC-29** — Product texts say "blueprint" and "blueprint plugin"; "agent type" stays
retired. The code follows ([AGT-155](agent-model-workforce.md#agt-155)): manifest kind and block `blueprint`,
`agents.blueprint`, `blueprint.agent_settings`, `AgentProfile.blueprintSettings`. The Agent
Builder's "Bauplan" (UI key `blueprint`) is the growing description of the agent being built, not a
blueprint; the two now share a word in code, and the key's name is open.
*Source: ADR 0457; ADR 0466.*

<a id="doc-30"></a>**DOC-30** — Five code names followed the glossary as a hard cut, each with its own
decision: `system-function` (ADR 0459), `working_mode` (ADR 0460), `personality` (ADR 0461), `helper`
(ADR 0462), `group` and `member` (ADR 0463). An old name has no alias and no dual read; where a third
party can still send one it is refused by name ([PLG-131](plugin-platform.md#plg-131),
[PLG-132](plugin-platform.md#plg-132), [PLG-134](plugin-platform-services.md#plg-134),
[AUT-56](auth-gates.md#aut-56), [CON-40](conductor-runs.md#con-40)). Stored data is migrated; rows of
the admin audit log keep the strings of their day, as do applied migration files, package changelogs,
`docs/CHANGELOG.md`, earlier changelog fragments, upgrade notes of released versions and `specs/`. Four
guard tests fail when an old name comes back in `kernel/src`, `kernel/packages` or
`kernel/test` (the persona guard also in `kernel/assets`, the group guard also in
`kernel/migrations`) outside an allow-list that states each reason: `systemFunctionVocabularyGuard.test.ts`
(also across a comment line break), `personaVocabularyGuard.test.ts`, `helperVocabularyGuard.test.ts`,
`groupVocabularyGuard.test.ts`. They do not scan `docs/`: `docs/terminology.md` and the upgrade notes
name the old words on purpose. idaria Admin and every plugin repository switch in the same release
(`docs/upgrading.md`).
*Source: ADR 0459; ADR 0460; ADR 0461; ADR 0462; ADR 0463.*

## Accepted residual risks

<a id="doc-20"></a>**DOC-20** — MIT gives no reciprocity and no explicit patent grant: forks need not
contribute back, a competitor may build a closed offering on the kernel, and patent protection rests
on the implied licence. Accepted by the kernel maintainers for adoption and a commercial plugin
ecosystem.
*Source: ADR 0002.*

<!-- rebrand-keep:start -->
<a id="doc-21"></a>**DOC-21** — The hard cut breaks every consumer of an old name at once, with no
bridge: desktop installs under the old `appId` get no auto-update and are reinstalled; an old env
var name is ignored; sessions under the old cookie name are invalid; OAuth and CIMD clients and
webhook receivers that check `x-omadia-*` headers or the old well-known path must be registered or
updated again; old image names and the old hub domain are not served. Searching history needs both
names. Accepted by the owner on 2026-11-29 because no installation served external users.
*Source: ADR 0362.*
<!-- rebrand-keep:end -->

<a id="doc-22"></a>**DOC-22** — An ADR is no longer immutable: the pull request and git history are
its record. The migration to this form reclassified about 370 records at once; a wrong cut is fixed
by a later pull request, using the original from git history.
*Source: ADR 0451.*

<a id="doc-23"></a>**DOC-23** — `specs/<number>-<slug>/` holds the normative detail of a feature (early specs numbered in
sequence, later ones by issue number; a folder may hold spec, plan, tasks, data model, contracts and acceptance). The
division of labour: a spec says what a feature must satisfy, an ADR records one decision, the area specs in
`docs/areas/` hold the rules, `docs/architecture.md` the one-page map (components, code layout, turn flow,
commands; no rules of its own), changelog fragments the fixes and incidents, `docs/security-architecture.md` only the map from old security
section numbers (`§10m`) to rule ids. A change without its documentation update is not finished. How
specs, worktrees and pull requests are worked is [CIP-7](ci-process.md#cip-7).
*Source: ADR 0157; ADR 0451.*

<a id="doc-31"></a>**DOC-31** — Thirteen more code names followed the glossary on 2026-12-11 as a hard cut, each
with its own decision and its rule: blueprint (ADR 0466, [AGT-155](agent-model-workforce.md#agt-155)), moderator
(ADR 0467, [FAC-28](facilitators.md#fac-28)), Privacy Shield (ADR 0468, [PRV-37](privacy-shield.md#prv-37)), fact
check (ADR 0469, [TRN-41](turn-pipeline.md#trn-41)), bot (ADR 0470, [CHN-27](channels.md#chn-27)), clarifying
question (ADR 0471, [TRN-42](turn-pipeline-loop.md#trn-42)), sign-in mode (ADR 0472,
[MCP-48](mcp-oauth.md#mcp-48)), acknowledgement (ADR 0473, [MCP-49](mcp-servers.md#mcp-49)), plugin source and MCP
source (ADR 0474, [PLG-136](plugin-platform-data.md#plg-136), [MCP-50](mcp-catalog.md#mcp-50)), fast lane (ADR
0475, [TRN-43](turn-pipeline.md#trn-43)), admin (ADR 0476, [AUT-57](auth-api.md#aut-57)), chat (ADR 0477,
[CHN-28](channels-turns.md#chn-28)), agent runtime (ADR 0478, [TRN-44](turn-pipeline-loop.md#trn-44)). What
[DOC-30](#doc-30) says holds for each: no alias, no dual read, an old name a third party can still send is refused
by name, stored data is migrated, history is not rewritten (audit rows, signed and hash-chained records, applied
migration files, changelogs, released upgrade notes, `specs/`, the file names and bodies of earlier ADRs). A name
that stays is frozen: listed in the term's ADR with its reason and pinned by a test, so it cannot be renamed by
accident nor used as cover for an old word. No rollback crosses these migrations: an image rollback needs the
database backup and the snapshot of the data volume taken before the update (accepted by the owner). One guard
test per term fails when an old spelling returns in `kernel/src`, `kernel/packages` or `kernel/test`
outside an allow-list that states each reason: `blueprintVocabularyGuard.test.ts`,
`moderatorVocabularyGuard.test.ts`, `privacyShieldVocabularyGuard.test.ts`, `factCheckVocabularyGuard.test.ts`,
`botVocabularyGuard.test.ts`, `clarifyingQuestionVocabularyGuard.test.ts`, `signInModeVocabularyGuard.test.ts`,
`acknowledgementVocabularyGuard.test.ts`, `pluginSourceVocabularyGuard.test.ts`, `fastLaneVocabularyGuard.test.ts`,
`adminVocabularyGuard.test.ts`, `chatVocabularyGuard.test.ts`, `agentRuntimeVocabularyGuard.test.ts`. They do not
scan `docs/`. Refusal messages for the former blueprint and moderator names cite ADR 0457 and ADR 0456, the
decisions on the words. Still open: `receipt` (the privacy evidence), `evidence` (the excerpt of a fact check) and
the folder `kernel/`. idaria Admin and every plugin repository switch in the same release
(`docs/upgrading.md`).
*Source: ADR 0466; ADR 0467; ADR 0468; ADR 0469; ADR 0470; ADR 0471; ADR 0472; ADR 0473; ADR 0474; ADR 0475; ADR 0476; ADR 0477; ADR 0478.*
