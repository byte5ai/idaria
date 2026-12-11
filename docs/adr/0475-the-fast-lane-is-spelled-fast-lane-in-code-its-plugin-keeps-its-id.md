# 0475 — The fast lane is spelled fast lane in code; its plugin keeps its id and a switched-off fast lane stays off

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name "fast path" for an agent's fast lane: package directory, service,
  setup keys, omission value, stream field

## Context

The fast lane is the helper of an agent that answers simple data questions without the full
model loop. The glossary retired "fast path" as a separate answer path; the per-agent switch has
long been named fast lane in schema and API, while the plugin, its service, its setup keys, the
blueprint omission and the decision the stream reports said "fast path". The owner decided on
2026-12-11 that the code follows
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut,
and that plugin ids that key stored data stay. The fast lane is on by default.
What happens to the stored setup keys of an instance that had switched it off?

## Considered Options

- **A — Rename everything but the plugin id; move the stored setup keys before plugins start;
  refuse a key that still arrives in the old spelling.**
- **B — Read both spellings of the setup keys:** lost because two spellings stay in storage and
  in every read.
- **C — Ignore an old key:** lost because the default is on: a fast lane an administrator
  switched off would come back on without a word.
- **D — Rename the plugin id:** lost because the installed-plugin record, the vault namespace,
  the migration ledger, grants and the dependencies of other plugins are keyed on it.

## Decision

Chosen option: **A**.

The service is `fastLane@1`, the setup keys are `fast_lane_*`, the blueprint omission is
`fast_lane`, the decision in the final stream event is `fastLaneDecision`, the decision tasks are
`fast-lane.*`. The per-agent switch keeps its name; where both meet in code the service has a
name of its own.

Before the plugins start, the kernel moves the setup keys in `installed.json` to the new
spelling; where both are stored the new one wins, and a second run changes nothing. A test
proves that an instance that had emptied the tool list or set the channels to none keeps the fast
lane off. A setup key in the old spelling that still reaches the plugin blocks its activation
with a named code; the omission value `fast_path` in a manifest is refused by name.

Frozen, each pinned by a test:

- **The plugin id and package name `@idaria/fast-path`.** The package takes a breaking version (0.8.0),
  because the names it exports at run time changed under the same id.
- **The memory paths of the learned plans and the answer cache** (`fastpath/…`): the memory
  store is itself a plugin, so nothing can move the files before they are read.

"Fast path" as plain English for an early return in other code is not the fast lane and stays.
The decision stored with earlier chat sessions is not rewritten.

## Consequences

- 🟢 **Good:** One spelling for the fast lane from the per-agent switch to the stream; a
  switched-off fast lane stays off.
- 🔴 **Bad:** Breaking for idaria Admin, channel plugins and the canvas plugin (stream field,
  SDK types, service name), for decision-model plugins (task ids) and for the moderator plugin,
  whose manifest names the omission. No update order avoids a gap there, because the previous
  kernel does not know the new value.
- 🔴 **Bad (accepted residual):** No rollback: an older kernel reads the old setup keys and finds
  none, so the fast lane runs with its defaults.
- 🔴 **Bad (accepted residual):** Plugin id and memory paths keep the old word for good.

## Rules

The rules that implement this decision: [TRN-43](../areas/turn-pipeline.md#trn-43),
[PLG-135](../areas/plugin-platform-data.md#plg-135), [DOC-31](../areas/product-docs.md#doc-31).

## Changes
