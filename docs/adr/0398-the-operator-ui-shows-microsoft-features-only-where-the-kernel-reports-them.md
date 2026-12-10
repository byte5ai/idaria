# 0398 — The operator UI shows Microsoft features only where the kernel reports them

## Status

Accepted — refined by [ADR-0412](0412-microsoft-operator-ui-stays-in-the-core-ui-and-offers-a-connect-teams-card.md) (Microsoft screens stay in the core UI; "Connect Microsoft Teams" card)

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel, decision of 2026-12-07: B with D for direct links), sweep 5 cluster S5-06
- **Supersedes:** —

## Context and Problem Statement

The Microsoft features of the operator UI come from different plugins and settings: the Teams
channel from `channel-teams`, the Teams identity of an agent and the tenant Teams sign-in from
the Microsoft 365 connector (`teamsProvisioner@1`), the Entra directory from a source the Teams
plugin registers ([ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)),
Entra sign-in from `MICROSOFT_APP_*` ([ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md)).
The UI rendered all of them unconditionally; each screen asked its own route and turned the
refusal into a warning, an empty table or an install hint. An instance without any Microsoft
plugin therefore looked half-configured (#2464). How does the UI learn which of these features
the instance has, early enough to decide whether a nav entry, tab or section exists at all?

## Decision Drivers

- The navigation must decide without a request per screen.
- The answer must not drift from the feature routes: the UI must never offer what the route
  would refuse, nor hide what it would serve.
- Plugins are installed and removed while the process runs.
- "Is Teams installed?" is several questions; each surface needs the capability it uses.
- Gating is presentation only. Authorization stays with each route.

## Considered Options

- **A — UI only, from the existing signals:** each screen gates on what its own route returns
  (`sources[]`, `provisioner_installed`, `channel_types`, the auth provider list).
- **B — The kernel publishes one capability summary** that the UI loads once in its shell.
- **C — The Microsoft UI moves into the Microsoft plugins** (plugin UI, ADR-0014 / 0066).
- **D — Keep everything visible, as an explicit "not set up" state.**

## Decision Outcome

Chosen option: **B**, with **D** only for direct links (owner decision of 2026-12-07), because it is the one option that lets
the navigation decide without extra requests while keeping a single derivation per flag.

- **The contract.** `GET /api/v1/operator/capabilities` (session-gated, `Cache-Control:
  no-store`) answers `{ capabilities: { teamsChannel, teamsProvisioner, teamsSignIn,
  entraDirectory, entraSignIn } }`, all booleans
  (`middleware/src/routes/operatorCapabilities.ts`). A failed probe answers
  `500 { code: 'capabilities.unavailable' }`.
- **One derivation per flag, the route's own check and wiring** (`operatorCapabilityProbes`).

  | Flag | True when | Same check as |
  |---|---|---|
  | `teamsChannel` | an installed channel plugin acts for the `teams` channel type | `GET /plugin-catalog` → `channel_types`, the binding routes (`registeredChannelTypes`) |
  | `teamsProvisioner` | `teamsProvisioner@1` is published and the kernel's identity store and job runner are wired (Postgres) | the agent Teams identity routes (`provisioner_installed`, 503 without them) |
  | `teamsSignIn` | the provisioner also publishes the delegated sign-in and the kernel's sign-in service is wired | `supportsDelegatedCatalogUpload`, the tenant sign-in route |
  | `entraDirectory` | the directory route is mounted (Postgres) and a source is registered, or a tenant was synced before | `GET /admin/directory` → `sources[]` (stored people stay readable after the plugin goes) |
  | `entraSignIn` | the Entra auth provider is active | the auth provider registry |

- **Flags gate presentation, never access.** Every feature route keeps its own check and
  refusal. A missing flag hides a surface; it does not make a route refuse, and a present flag
  grants nothing.
- **The UI fails open.** When the summary cannot be loaded (older kernel, 500), the UI shows
  what it showed before this record, so a UI ahead of its kernel never hides a working
  feature.
- **What the UI gates.** The Directory nav entry (`entraDirectory`), the tenant Teams sign-in
  section and the Teams identity panes of an agent, the Teams pane of the identity tab and
  the facilitator readiness request for a Teams identity (`teamsProvisioner`), the
  Teams-specific peer hints (`teamsChannel` / `teamsProvisioner`), and the Entra hint on the
  users page (`entraSignIn`). The tenant sign-in section gates on the provisioner rather than
  `teamsSignIn`, so a connector too old for the delegated sign-in still shows its upgrade
  hint. The agent tab that held the Teams identity and the own bots of other channels
  is called "Channels"; only its Teams part is gated.
- **Direct links (D).** A bookmarked page whose capability is missing shows one "not set up
  on this instance" state with a link to the plugin catalogue, not an error or an empty table.
- **Extending it.** A new flag is added only with a feature whose surfaces need it, and it is
  derived from that feature's route check. Slack, Discord and Telegram stay ungated for now:
  their own-bot pane already lists only installed channels.

### Consequences

- 🟢 **Good:** an instance without Microsoft plugins shows no Microsoft surfaces and no
  warnings; one request decides the navigation.
- 🟢 **Good:** the flags cannot claim more than the routes serve, because they call the same
  checks.
- 🔴 **Bad:** a new UI-facing kernel contract that the UI and kernel must keep in step; a
  pin that runs ahead of its kernel falls back to showing everything.
- 🔴 **Bad:** hidden features are less discoverable on a fresh install; the plugin catalogue
  is the only way in until a "connect Microsoft" entry point exists.
- ⚪ **Neutral:** not decided here — whether a fresh install should advertise the Microsoft
  features (a "Connect Microsoft Teams" card). Option C stays a possible long-term direction;
  option A was rejected. Either step needs its own record.

## Pros and Cons of the Options

### A — UI only

- 🟢 No kernel change; ships with a pin bump.
- 🔴 The nav cannot hide an entry without an extra request; the gating logic is duplicated
  across screens.

### B — Kernel capability summary

- 🟢 One source the nav can use; screens stay simple; extendable to other channels.
- 🔴 A new contract (this record) and a change in both repositories.

### C — Microsoft UI in the plugins

- 🟢 Nothing Microsoft-specific in the core UI.
- 🔴 A large move; conflicts with ADR-0300 (Directory in the admin area) and the kernel-owned
  Teams identity flow (ADR-0134); needs superseding records.

### D — Explicit "not set up" everywhere

- 🟢 Operators learn the features exist.
- 🔴 Still clutters every install without Microsoft.

## More Information

- Issue byte5ai/idaria#2464 (inventory of the ten surfaces).
- [ADR-0014](0014-plugins-are-only-the-delivery-form.md), [ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md),
  [ADR-0134](0134-agents-own-bots-on-channels.md), [ADR-0135](0135-channel-plugin-contract-and-channel-type-ownership.md),
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md),
  [ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md).
- UI side: `byte5ai/idaria-admin` (shell capability loading and the gated surfaces).
