# 0464 — The glossary keeps industry English and one word per thing; code names follow in their own pull requests

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), glossary of 2026-12-08 (proposal PR #2666)
- **Replaces:** the language rule of the glossary as it stood until 2026-12-11: a German word for
  every term (Werkzeug, Auslöser, Gespräch, Kern) and English "operator" for the administrator

## Context

The glossary gave every term a German word of its own. The 7,868 German UI texts did not follow
it: they say Tool 147 times and Werkzeug 39 times, Chat 147 and Gespräch 66, and several words
mean more than one thing (Team, Rolle, Freigabe, Sitzung). People who run idaria read the same
words in the Azure portal, in provider docs and in idaria; a translated word nobody else uses
costs them a lookup, and a word with two meanings makes help texts, support and specs ambiguous.
Code, manifests and stored data carry older names, and renaming them touches contracts.

Which rule decides what a thing is called, in the UI, the docs, the specs and finally the code?

## Considered Options

- **A — English stays where the industry uses it; one word per thing; the names hold everywhere
  and the code follows term by term.**
- **B — Keep the rule, a German word for every term, and correct the UI towards it:** no change
  to the glossary, but lost because it works against the words most UI texts and all neighbouring
  products use.
- **C — Rename everything, UI and code, in one change:** no period of differing names, but lost
  because it means thousands of hits across kernel, UI, plugins and stored data in one change,
  and breaks installed plugins and stored principals without a reviewed migration each.

## Decision

Chosen option: **A**, because it follows the words the UI and its readers already use most,
removes every doublet and keeps each contract change small enough to review.

- **English stays where the word is usual in the industry:** Tool, Trigger, Secret, Vault, Turn,
  Tenant, Provider, Kernel, Chat. The German column of the glossary uses them too. Doublets and
  mixed forms go (Werkzeug, Auslöser, Gespräch, Kern, Tresor, Geheimnis, Mandant, Anbieter, LLM,
  Connector).
- **One word has one meaning.** A word that meant several things keeps one of them; the others
  get a word of their own (Team, Rolle, Freigabe, Sitzung, Prozess, Rückfrage, Delegation,
  Systemmodul, Quittung, Zeitplan).
- **The person who runs an instance is the "Administrator"** in both languages; "Admin" stays
  only in the product name "idaria Admin".
- **The names hold for UI, help, docs, specs and the glossary, and later for the code, down to
  stored data.** The order is glossary, UI texts, code.
- **Code names follow in pull requests of their own,** one per term, with an ADR where a contract
  is touched (the plugin SDK, the channel SDK, manifest kinds, HTTP fields, migrations). The
  [glossary](../terminology.md) marks each differing code name as "changes" (decided) or "open"
  (not decided). This record renames no identifier.
- **Until a code name has changed,** new code uses the code name that exists and prose uses the
  product word.

The single terms with a decision of their own are
[ADR-0465](0465-system-function-replaces-system-module-as-the-product-term.md) (system function),
[ADR-0455](0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md) (Konsultation and
Rückfrage), [ADR-0456](0456-moderator-replaces-facilitator-in-product-texts.md) (moderator) and
[ADR-0457](0457-blueprint-replaces-archetype-as-the-product-term.md) (blueprint).

## Consequences

- 🟢 **Good:** One word per thing across UI, docs and specs; the German UI needs fewer changes
  than under the old rule.
- 🟢 **Good:** Every contract change gets its own review and, where needed, its own ADR and
  migration.
- 🔴 **Bad (accepted residual):** Where product word and code name differ (frozen names, open
  points), readers need the glossary's column "Code name today".
- 🔴 **Bad:** Issues, pull requests and the changelog keep the older words; they are not
  rewritten.
- 🔴 **Bad:** The English column is a proposal until the English UI texts are counted; the open
  points stay open in the glossary.

## Rules

The rules that implement this decision: [DOC-24](../areas/product-docs.md#doc-24),
[DOC-25](../areas/product-docs.md#doc-25).

## Changes

- 2026-12-11, #2978: thirteen more code names followed (ADR-0466 to ADR-0478); the residual
  no longer names `operator`.
