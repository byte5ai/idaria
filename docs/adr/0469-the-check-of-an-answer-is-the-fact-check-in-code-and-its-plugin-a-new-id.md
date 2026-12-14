# 0469 — The check of an answer is the fact check in code, schema and stream; its plugin has a new id

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "verifier" for the answer check of
  [ADR-0070](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md): package,
  plugin id, tables, stream event, answer source, environment variables and setup keys

## Context

The product says fact check; the code said "verifier" for the package, the plugin, two tables,
the event of the chat stream, a field of every answer, seven environment variables and the
plugin's setup keys. "Verifier" also names other things in the code: the PKCE code verifier, the
SCRAM verifier, the single sign-on token check, the checks of provider credentials, the scans of
skills, MCP tools and plugin packages, and the check of the evidence chain. The owner decided on
2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut
and that this safety function gets a new plugin id.
What is renamed, how is the word spelled, and how does an enforcing fact check survive?

## Considered Options

- **A — Rename only the answer check, in three fixed spellings; new plugin id with the stored
  state moved before plugins start.**
- **B — Rename every "verifier":** lost because the others are different things, several of them
  names of a protocol.
- **C — The short form "fact":** lost because the knowledge graph has facts.
- **D — Keep the plugin id:** lost by owner decision, as for the Privacy Shield
  ([ADR-0468](0468-the-privacy-shield-has-one-name-in-code-and-its-plugin-a-new-id.md)).
- **E — Keep the names of the public stream:** lost because the public API would say what the
  product no longer says.

## Decision

Chosen option: **A**.

The plugin is `@idaria/fact-check`. The spellings are fixed: `factCheck` in identifiers, the
service (`factCheck@1`), the model role and the field of an answer; `fact-check` in the plugin
id, the stream event, the answer source `fact-check-blocked` and the usage source; `fact_check`
in setup keys, tables and the decoration; `FACT_CHECK_*` in the environment. The stream of the
public API (`/api/public/v1`) carries the new names too. Verdict statuses and badge values are
unchanged.

The stored state follows: the kernel moves the plugin's record, uninstall mark, vault scope and
setup keys before the installed plugins are read; a core migration moves the id in bindings and
grants; a knowledge-graph migration renames the two tables and the usage source; a migration of
the Postgres memory store renames the keys in stored chat sessions. A test starts an instance
whose fact check was set to `enforce` and finds it enforcing.

Refused by name: each of the seven old environment variables stops the kernel at start; a setup
key in the old spelling that still reaches the plugin blocks its activation with a named code.

Frozen, each pinned by a test:

- **The key `verifierEgress` of the privacy evidence.** The record is hash-chained and signed;
  stored rows are never rewritten, and the reader and the writer keep the key.
- **The file names of the applied knowledge-graph migrations** that created the tables.

## Consequences

- 🟢 **Good:** One word, three spellings with a rule; an enforcing instance keeps enforcing.
- 🔴 **Bad:** Breaking for every client of the chat stream, the public API included, for idaria
  Admin, channel plugins that render the badge and privacy providers: a provider that keeps the
  old method name gets every excerpt request of the fact check blocked (fail closed).
- 🔴 **Bad (accepted residual):** No rollback across the migrations; an older kernel writes its
  verdicts to tables that no longer exist.
- 🔴 **Bad (accepted residual):** Chat sessions in a file-based memory store are not rewritten;
  earlier sessions there lose their badge.
- 🔴 **Bad:** The evidence carries the old word in one key for good.

## Rules

The rules that implement this decision: [TRN-41](../areas/turn-pipeline.md#trn-41),
[PLG-135](../areas/plugin-platform-data.md#plg-135), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
