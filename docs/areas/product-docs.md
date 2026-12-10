# Product, licence and documentation — rules

**Code:** `README.md`, `LICENSE`, `CITATION.cff`, `docs/`, `docs/readme-guidelines.md`,
`docs/trust-and-privacy.md`, `scripts/rebrand/`, `middleware/scripts/check-no-old-brand.mjs`,
`middleware/test/readmeShape.test.ts`, `middleware/test/docsClaimsGuard.test.ts`,
`middleware/test/adrIndexGuard.test.ts`
**Decisions:** [ADR-0002](../adr/0002-mit-license-for-oss-core.md) MIT licence for the open-source core,
[ADR-0362](../adr/0362-product-name-is-idaria.md) the product name is idaria,
[ADR-0451](../adr/0451-adrs-record-decisions-area-specs-hold-the-rules.md) docs state what holds

## Licence

<a id="doc-1"></a>**DOC-1** — The core is released under the MIT licence (`LICENSE`, `CITATION.cff`,
`middleware/package.json`). The core's licence does not dictate plugin licensing: each plugin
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

<a id="doc-4"></a>**DOC-4** — Existing instances move over through a one-time migration run once per
instance (`scripts/rebrand/migrate-instance.mjs`, runbook `docs/rebrand-instance-migration.md`):
plugin ids in stored data, `plg_omadia_*` schemas, `omadia_plg_*` roles, renamed columns, the
installed-plugin registry and vault namespaces. It is not permanent kernel compatibility code.
Database objects of earlier migrations are renamed by one new migration per series that owns
them (core `0126`, knowledge graph `0041`), because the core series runs before the
knowledge-graph series at boot. Rows of the receipt chain (`turn_receipts`, checkpoints, stream
heads, the anchor file) are never rewritten: they are hash-chained and signed, so the old plugin
ids stay in them as data.
*Source: ADR 0362.*

<a id="doc-5"></a>**DOC-5** — Constants that are inputs to signatures, key derivation or idempotency
keys of existing data keep the old name, each with a comment that says so and an exact-string
allowlist entry: `omadia-audit-checkpoint-v1` (signing domain of audit checkpoints),
`omadia/dataset-cell-encryption/v1` (key derivation of encrypted dataset cells),
`omadia/dataset-link-key/v1` (persisted link-key columns), `omadia-teams-app:` (hash input of the
stable Teams app id), and, in the Microsoft 365 connector plugin, `omadia-teams-publisher` (unique
name of the publisher app in the customer's Entra tenant).
*Source: ADR 0362.*
<!-- rebrand-keep:end -->

<a id="doc-6"></a>**DOC-6** — The Azure objects of an agent's Teams identity are found by name and
the names are immutable, so the name prefix is stored per Teams identity
(`agent_teams_identities.name_prefix`, core migration `0127`). Rows that existed when it ran keep
the old prefix, new rows get `idaria`, and a reset (which deletes the old objects) moves the row to
`idaria`. Resume and reset use the stored prefix.
*Source: ADR 0362.*

<a id="doc-7"></a>**DOC-7** — The CI gate `npm run check:old-brand` (`middleware/scripts/check-no-old-brand.mjs`,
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

<a id="doc-10"></a>**DOC-10** — `middleware/test/readmeShape.test.ts` holds the README to at most 220
lines, prose paragraphs of at most 75 words, sentences of at most 40 words, table cells of at most
30 words, no fine-print markers, no em dash and no middle dot. Active verbs and outcome-first
wording are a review rule; no test judges them.
*Source: ADR 0011.*

<a id="doc-11"></a>**DOC-11** — `middleware/test/docsClaimsGuard.test.ts` ties public security claims
to the code: its positive checks read `docs/trust-and-privacy.md`, and its retired-overclaim scan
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

<a id="doc-18"></a>**DOC-18** — `middleware/test/adrIndexGuard.test.ts` enforces the shape: the
budgets, the index, that every ADR is linked from an area spec, and that every redirect resolves.
*Source: ADR 0451.*

<a id="doc-19"></a>**DOC-19** — Every merge needs the approval of a code owner other than the author.
Known deviation: see [#2772](https://github.com/byte5ai/idaria/issues/2772).
*Source: ADR 0451.*

## Accepted residual risks

<a id="doc-20"></a>**DOC-20** — MIT gives no reciprocity and no explicit patent grant: forks need not
contribute back, a competitor may build a closed offering on the core, and patent protection rests
on the implied licence. Accepted by the core maintainers for adoption and a commercial plugin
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
`docs/areas/` hold the rules, `docs/middleware-agent-handoff.md` the architecture, changelog fragments the fixes and
incidents, `docs/security-architecture.md` security. A change without its documentation update is not finished. How
specs, worktrees and pull requests are worked is [CIP-7](ci-process.md#cip-7).
*Source: ADR 0157; ADR 0451.*
