# 0434 — Labels in a typed workflow action result are localized text

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** owner, idaria maintainers
- **Supersedes:** none
- **Amends:** [ADR-0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md)
  (the type of every `label` in `workflowActionResult@1`; everything else in ADR-0417 stands,
  and ADR-0417 is not superseded)

## Context and Problem Statement

ADR-0417 made the display fields on the workflow graph (`step.label`, `graph.phases[].label`,
`transition.label`) `LocalizedText` in the sense of
[ADR-0132](0132-conductor-workflow-templates-are-slot-parameterized-data.md), but said of the
typed action result only "every `label` 120", and the code typed those labels as `string`. The
run view of the English operator UI therefore showed German count labels ("würde erinnern")
from the Pleo plugin. A result is stored once and read later by people with different
locales, and only the plugin knows what its counts mean. How does a label in a typed action
result reach each reader in their language?

## Decision Drivers

- A stored result has many readers; the language cannot be fixed when the action runs.
- The plugin is the only party that knows the meaning of its counts, fields and links.
- Plugins that send a plain string today must keep working unchanged.
- Nothing a plugin sends may outlive the retention of ADR-0417 or leak through an error text.

## Considered Options

- **A — every label is a plain string or a locale map with a required `en`**
- **B — the operator UI translates a label by its `key`**
- **C — the plugin writes the label in the instance language at run time**
- **D — a separate `labels` map beside `label`**
- **E — change ADR-0417 in place**

## Decision Outcome

Chosen option: **A**, because it puts the texts where the knowledge is, keeps one field for
one thing, and is the shape the graph labels of ADR-0417 already have.

- **Shape.** `summary[].label`, `items[].fields[].label` and `items[].link.label` are
  `WorkflowResultText` (`@idaria/plugin-api`): a plain string, or a locale map
  (`WorkflowResultTextMap`) such as `{ en: 'would remind', de: 'würde erinnern' }`. A plain
  string reads as English and is shown unchanged in every locale.
- **Bounds of a map.** A non-empty `en` entry is required. Keys are language tags of at
  most language, script and region (`/^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?$/`,
  for example `de`, `pt-BR`, `zh-Hant-TW`, `es-419`; at most 12 characters). This is stricter
  than the locale maps of
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  on purpose: summary labels outlive the retention, so a key must not be able to carry data
  (an open-ended tag such as `en-DE89-3704…` could hold an account number).
  At most 16 locales. Every entry is non-empty and at most 120 characters: the label bound of
  ADR-0417, now per locale.
- **Validation.** The kernel rebuilds the map from its entries. A key that is no language
  tag, a missing `en`, an empty or too long entry, or more than 16 locales make the whole
  result invalid: the step fails with `action_result_invalid`, as for any other invalid result
  (ADR-0417, [ADR-0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md)).
  A label is never truncated or repaired. The problem text never repeats a locale key, a
  label text or a summary key (it names an entry by its position), because the problem is
  stored with the run and no retention or purge reaches it.
- **Resolution.** The kernel stores and returns labels unchanged and never resolves them. The
  operator UI picks the reader's locale and falls back to `en`, as it does for step, phase and
  transition labels.
- **Landing order.** An operator UI that reads result labels as strings only drops an entry
  whose label is a map (the count disappears) and shows a link's URL instead of its label. So
  the UI that resolves maps ships (idaria-admin change plus a pin bump in `admin-ui.json`)
  before any plugin sends a map; a plugin raises its plugin-api compat to 1.132.0 when it does.
- **Retention.** Unchanged: summary labels stay; field and link labels leave with their
  person fields.
- **Contract.** plugin-api 1.132.0, additive: the change widens a field a plugin produces, so
  a plugin that sends a plain string still compiles and still passes.

### Consequences

- 🟢 **Good:** every reader sees a plugin's counts, fields and links in their own language.
- 🟢 **Good:** existing plugins need no change; labels follow one rule on the graph and in the result.
- 🔴 **Bad:** a consumer of a stored result must handle two shapes of a label.
- 🔴 **Bad:** a plain string in another language than English is shown as it is; the kernel
  cannot tell.
- ⚪ **Neutral:** the operator UI resolves result labels; plugins with readers in several
  languages move to locale maps.

## Pros and Cons of the Options

### A — plain string or locale map with a required `en`

- 🟢 One field, the plugin's own words, a defined fallback.
- 🔴 A union type for every consumer.

### B — the operator UI translates by `key`

- 🟢 No change to the contract.
- 🔴 The UI cannot know a plugin's keys; it would need a catalog per plugin.

### C — the plugin uses the instance language at run time

- 🟢 The label stays a string.
- 🔴 The result is stored once and read later by readers of different locales.

### D — a separate `labels` map beside `label`

- 🟢 `label` keeps its type.
- 🔴 Two fields for one thing; a consumer of the plain string would ignore the map.

### E — change ADR-0417 in place

- 🔴 Accepted ADRs are never rewritten; the decision gets its own record.

## More Information

- Types: `middleware/packages/plugin-api/src/workflowActionResult.ts` (`WorkflowResultText`,
  `WorkflowResultTextMap`).
- Validation: `middleware/src/conductor/typedActionResult.ts` (`displayText`,
  `MAX_TEXT_LOCALES`, `LOCALE_KEY`); tests in `middleware/test/conductorTypedActionResult.test.ts`.
