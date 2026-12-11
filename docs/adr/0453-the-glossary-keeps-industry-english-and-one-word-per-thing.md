# 0453 — The glossary keeps industry English and one word per thing; code names follow in their own pull requests

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (Confluence "idaria - Glossar", proposal PR #2666)
- **Supersedes:** the language rule of `docs/terminology.md` as it stood until 2026-12-11 (German column: Werkzeug, Auslöser, Gespräch, Kern; English "operator" for the administrator). No ADR recorded that rule.

## Context and Problem Statement

`docs/terminology.md` gave every term a German word of its own (Werkzeug, Auslöser,
Gespräch, Kern). The 7,868 German UI texts of the operator UI did not follow it: they say
Tool 147 times and Werkzeug 39 times, Chat 147 and Gespräch 66, and several words mean
more than one thing (Team, Rolle, Freigabe, Sitzung). Which rule decides what a thing is
called, in the UI, the docs, the specs and finally the code?

## Decision Drivers

- People who run idaria read the same words in the Azure portal, in provider docs and in
  idaria; a translated word nobody else uses costs them a lookup.
- A word with two meanings makes help texts, support and specs ambiguous.
- Code, manifests and stored data carry older names; renaming them touches contracts
  (plugin-api, channel-sdk, manifest kinds, HTTP fields, stored principals).

## Considered Options

- **A — Keep the rule: a German word for every term**, and correct the UI towards it.
- **B — English stays where the industry uses it; one word per thing; the names hold
  everywhere and the code follows term by term.**
- **C — Rename everything, UI and code, in one change.**

## Decision Outcome

Chosen option: **B**, because it follows the words the UI and its readers already use
most, removes every doublet and keeps each contract change small enough to review.

1. **English stays where the word is usual in the industry**: Tool, Trigger, Secret, Vault,
   Turn, Tenant, Provider, Kernel, Chat. The German column of the glossary uses them too.
   Doublets and mixed forms go (Werkzeug, Auslöser, Gespräch, Kern, Tresor, Geheimnis,
   Mandant, Anbieter, LLM, Connector).
2. **One word has one meaning.** A word that meant several things keeps one of them; the
   others get a word of their own (Team, Rolle, Freigabe, Sitzung, Prozess, Rückfrage,
   Delegation, Systemmodul, Quittung/Beleg/Nachweis, Zeitplan/Routine).
3. **The person who runs an instance is the "Administrator"** in both languages; "Admin"
   stays only in the product name "idaria Admin".
4. **The names hold for UI, help, docs, specs and the glossary, and later for the code,
   down to stored data.** The order is glossary, UI texts, code.
5. **Code names follow in pull requests of their own**, one per term. `terminology.md`
   marks each differing code name as **changes** (decided: `role` → `group`, `sub-agent` →
   `helper`, `persona` → `personality`, `persona_skill` → `working_mode`, plugin kind
   `extension` goes away) or **open** (not decided: `operator`, `conversation`,
   `facilitator`, `archetype`, `orchestrator`, `system-module`, `privacy-guard`,
   `verifier`, the folder `middleware/` and others). This record renames no identifier.
6. Until a code name has changed, new code uses the existing code name and prose uses the
   product word.

### Consequences

- 🟢 **Good:** one word per thing across UI, docs and specs; the German UI needs fewer
  changes than under the old rule.
- 🟢 **Good:** every contract change gets its own review and, where needed, its own ADR
  and migration.
- 🔴 **Bad:** for a while product word and code name differ (for example "Gruppe" and
  `role:<key>`); readers need the column "Code name today".
- 🔴 **Bad:** accepted ADRs, issues and the changelog keep the older words; they are not
  rewritten.
- ⚪ **Neutral:** the English column is a proposal until the English UI texts are counted;
  the open points of the glossary stay open in `terminology.md`.
- ⚪ **Neutral:** `role` → `group` will supersede the code part of
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  ("the code name stays `role`") in the pull request that makes that change.

## Pros and Cons of the Options

### A — A German word for every term

- 🟢 No change to the glossary.
- 🔴 Works against the words most UI texts and all neighbouring products use.

### B — Industry English, one word per thing, code follows per term

- 🟢 Matches usage; small, reviewable steps.
- 🔴 A period in which product word and code name differ.

### C — One big rename

- 🟢 No period of differing names.
- 🔴 Thousands of hits across kernel, UI, plugins and stored data in one change; breaks
  installed plugins and stored principals without a reviewed migration each.

## More Information

- [`docs/terminology.md`](../terminology.md) carries the terms; its sections "Naming rules",
  "Split words", "Retired terms" and "Open points" are the working form of this record.
- Order of the change: glossary (this pull request), then the UI texts in
  `byte5ai/idaria-admin` (`messages/de/`, `messages/en/`) with a pin bump here, then the
  code, one pull request per term, with an ADR where a contract is touched (plugin-api,
  channel-sdk, manifest kinds, HTTP fields, migrations).
- Related records: [ADR-0454](0454-system-function-replaces-system-module-as-the-product-term.md),
  [ADR-0455](0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md),
  [ADR-0456](0456-moderator-replaces-facilitator-in-product-texts.md),
  [ADR-0457](0457-blueprint-replaces-archetype-as-the-product-term.md).
