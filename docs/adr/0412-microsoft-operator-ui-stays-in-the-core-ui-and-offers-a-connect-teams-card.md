# 0412 — The Microsoft operator UI stays in the core UI; an instance without Teams offers one "Connect Microsoft Teams" card

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel, decision of 2026-12-07: keep ADR-0398 with a review date, add the card)
- **Supersedes:** —

## Context and Problem Statement

[ADR-0398](0398-the-operator-ui-shows-microsoft-features-only-where-the-kernel-reports-them.md)
lets the kernel report which Microsoft features an instance has
(`GET /api/v1/operator/capabilities`), and the operator UI hides what is not there. It left two
questions open and asked for a record for each: whether the Microsoft screens should move into
the Microsoft plugins (its option C, #2535), and whether a fresh install should advertise the
Microsoft features (byte5ai/idaria-admin#55). Since the gating landed, an operator who wants
Teams on an instance without it sees no starting point at all; the plugin catalogue is the only
way in. Do the Microsoft screens stay in the core UI, and how does an instance without Teams
point to it?

## Decision Drivers

- The Teams identity flow ([ADR-0134](0134-agents-own-bots-on-channels.md)) and the Entra
  directory ([ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md))
  are kernel-owned; their screens sit inside core pages (agent channels tab, admin area).
- The plugin UI host ([ADR-0066](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md))
  serves a plugin's own page in a frame. It has no slot that puts plugin UI into a core page.
- Gating stays presentation only (ADR-0398): nothing the UI shows or hides grants or refuses
  access.
- An operator must be able to find Teams without knowing that a plugin delivers it.
- No new kernel contract unless a surface needs one.

## Considered Options

For the screens (#2535):

- **Keep ADR-0398:** the Microsoft screens stay in the core UI, gated by the capability summary;
  reviewed at a set date.
- **Screens in the plugins** (ADR-0398's option C): the Teams and Entra screens are delivered by
  the plugins through the plugin UI host; the core UI carries none.

For the entry point (idaria-admin#55):

- **Card:** one "Connect Microsoft Teams" card where the hidden Teams surfaces would be, linking
  to the plugin catalogue.
- **No card:** the plugin catalogue stays the only way in.

## Decision Outcome

Chosen: **Keep ADR-0398** and **Card**, because the screens belong to kernel-owned flows that the
plugin UI host cannot place into core pages today, and because hiding features must not make
them undiscoverable.

- **ADR-0398 stands unchanged.** The Microsoft screens stay in the core UI, gated by the
  capability summary. Moving them into the plugins needs a new record that supersedes ADR-0398
  together with the parts of ADR-0134 and ADR-0300 that place these flows in the kernel.
- **Review by 2027-06-07.** An earlier review is in order if the plugin UI host gains a way to
  contribute UI inside a core page (a slot, not a nav entry), or if a second vendor's features
  need the same kind of gated screens.
- **Where and when the card shows.** ADR-0398 hides the Teams part of an agent's "Channels" tab
  and the tenant Teams sign-in section when `teamsProvisioner` is `false`. In exactly those two
  places, under exactly that condition, the operator UI shows one "Connect Microsoft Teams" card
  instead. It reads the existing flag; it adds no flag and no kernel route. When the summary
  cannot be loaded, the UI fails open as in ADR-0398 and shows the surfaces, so it shows no
  card.
- **A link, not an action.** Teams needs two plugins: the Teams channel (`@idaria/channel-teams`,
  flag `teamsChannel`) and the Microsoft 365 connector (`@idaria/integration-microsoft365`,
  `teamsProvisioner@1`). The card says so and links to the catalogue entry of each one that is
  not installed (`/capabilities/plugins/<id>`). It installs nothing; install, consent and setup
  stay in the catalogue flow. Texts are en/de
  ([ADR-0159](0159-web-ui-i18n-plain-json-catalogs-and-ratchets.md)).
- **Where it is built.** The card is a change in `byte5ai/idaria-admin` (#55) and reaches the
  core through a pin bump ([ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md)).

### Consequences

- 🟢 **Good:** an operator without Teams sees where Teams would be and which plugins bring it,
  without the clutter ADR-0398 removed.
- 🟢 **Good:** no new contract; the card follows the same flag as the surfaces it replaces.
- 🔴 **Bad:** the core UI keeps Microsoft-specific screens and a Microsoft-specific card; the
  vendor neutrality of moving the screens into the plugins is postponed.
- 🔴 **Bad:** the card names one vendor. A second vendor with gated features needs its own
  entry point or a generic one.
- ⚪ **Neutral:** the card covers Teams only. Entra sign-in and the Entra directory keep their
  ADR-0398 behaviour; a "connect" entry for them would be a separate decision.

## Pros and Cons of the Options

### Keep ADR-0398

- 🟢 Already built and tested; no move of kernel-owned flows.
- 🔴 Microsoft-specific screens stay in the core UI.

### Screens in the plugins

- 🟢 The core UI carries nothing vendor-specific.
- 🔴 Needs a plugin UI slot inside core pages that does not exist, and superseding records for
  the kernel-owned Teams identity flow and the directory.

### Card

- 🟢 One visible starting point, derived from an existing flag.
- 🔴 One more vendor-specific element in the core UI.

### No card

- 🟢 Nothing to build.
- 🔴 Teams stays undiscoverable on instances without it.

## More Information

- Issues byte5ai/idaria#2535 (ADR-0398's option C, from #2464), byte5ai/idaria-admin#55.
- [ADR-0398](0398-the-operator-ui-shows-microsoft-features-only-where-the-kernel-reports-them.md),
  [ADR-0066](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md),
  [ADR-0134](0134-agents-own-bots-on-channels.md),
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md),
  [ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md).
- UI side: `byte5ai/idaria-admin` — `src/lib/operator-capabilities`, `src/components/shell/nav-model.ts`,
  `src/features/shared/not-set-up.tsx`.
