# Web UI — rules (plugins: store, install and update, grants, kept data, the plugin UI host, language)

<!-- Part 4 of the web-ui spec; see web-ui.md for the parts. UI paths are relative to the idaria-admin root at the
pinned commit, kernel paths to `middleware/`. The kernel halves are in the plugin-platform and builder specs. -->

**Code:** idaria-admin `src/features/plugins/`, `src/features/plugin-ui/`, `src/features/builder/`, `src/i18n/`,
`messages/{de,en}/`, `scripts/check-i18n.mjs`

## Store and the plugin page

<a id="wui-17"></a>**WUI-17** — The store card and the plugin header show "unsigned" for a plugin whose store entry
reports `signed: false` (the kernel reports it for every plugin; a signer only when `signed_by` is set). An activation
failure shows the translated activation code with the kernel's raw error text as detail below it (store header after
an update, install wizard, grant step). The uninstall dialog of a boot-managed built-in says the uninstall does not
stick, driven by the kernel's `built_in_uninstall` (`persistent` | `reinstalled_at_boot`). Before install, the plugin
page's manifest panel shows the plugin's own memory trees (`permissions_summary.memory_trees`), the entity systems it
may write (`graph_entity_systems`, with a notice, repeated in the install wizard, when another installed plugin writes
the same system), `network_rate_limit_per_minute`, `permissions.turn_uploads` (media types, size limit in MB),
`permissions.directory`, the kernel capabilities (`kernel_capability_details`), the plugin's `mcp_dependencies`
(catalogue id and tools), and labels `conductor_only` capabilities "runs only as a workflow step" (also in the install
wizard). Where a package is installed or uploaded, the UI carries the trust sentence: a plugin runs in the kernel
process with the kernel's rights, and the kernel cannot tell a foreign package from byte5's. The UI's server-side
fetches to the kernel give up after 10 s (`RSC_FETCH_TIMEOUT_MS`), above the kernel's registry index deadline (5 s,
cap 8 s). Known deviation: see [#2926](https://github.com/byte5ai/idaria/issues/2926).
*Source: ADR 0001; ADR 0044; ADR 0046; ADR 0047; ADR 0051; ADR 0167; ADR 0395; ADR 0407; ADR 0411; ADR 0415; ADR 0416;
ADR 0418; ADR 0423.*

## Install, update and grants

<a id="wui-18"></a>**WUI-18** — The install wizard's permission step lists each declared kernel capability with display
name, id and tools, each starting unticked (unlike `sql`, which starts ticked, and `public_paths`, which start
selected). Install step and grants panel say that granting the sandbox capability is code execution: commands of the
plugin's choosing in a persistent container, with the network reach of the sandbox profile. The update dialog names
the kernel capabilities a version adds (`adds_kernel_capabilities`, ungranted until ticked in the grants panel); the
update confirmation for `removes_conductor_only` lists the tools and the agents that would gain them as tools, or says
no agent holds the plugin. The plugin-assignment dialog says in words that the plugin "reads files people send this
agent" (assignment is the administrator's consent). The grants panel holds the per-host TLS trust (CA certificates per exact
host of the installed plugin), and the consent surface has a policy editor for `direct_messages` (not a tick box) and a
list of the sends made.
*Source: ADR 0395; ADR 0407; ADR 0415; ADR 0420; ADR 0423.*

<a id="wui-19"></a>**WUI-19** — The uninstall dialog says what stays after the uninstall (the plugin's data). A view "data
of uninstalled plugins" lists them with a preview and a delete that stays disabled until the administrator types the plugin
id exactly. On `409 runtime.sql_existing_data` the grant dialog (install step and grants panel) shows the kernel's
summary and an "adopt existing data" checkbox; unticked, the plugin gets no database access. `install.kept_data` is
answered with a localised confirmation offering "adopt" or "delete first" (which opens the plugin's purge page), and
`install.kept_data_unreadable` is localised and retryable. The kernel change and the UI pin bump that answers it ship
in the same release. The plugin page shows the person-data state per table: declared, no person data, undeclared,
contested. Copy exists for the activation code `person_data_invalid` (with the named problems), for the user-purge
warnings `plugin_data_undeclared`, `plugin_count_failed`, `plugin_data_busy`, `plugin_data_declarations_pending`,
`plugin_ledger_unreadable`, `plugin_evidence_unavailable`, for `plugin_data.declarations_pending`, and for the
`evidence` of includable entries. Known deviation: see [#2927](https://github.com/byte5ai/idaria/issues/2927).
*Source: ADR 0425; ADR 0426; ADR 0441.*

<a id="wui-20"></a>**WUI-20** — A setup field of type `mcp_server` is a picker of connected servers, narrowed to the
field's `catalog_id` when it states one; nobody types an id, and without a matching server the picker links to the
connect wizard. Known deviation: see [#2928](https://github.com/byte5ai/idaria/issues/2928).
*Source: ADR 0418.*

## The plugin UI host

<a id="wui-21"></a>**WUI-21** — The shell hosts a plugin UI at `/plugin-ui/<pluginId>` ([WUI-5](web-ui.md#wui-5)) in a
frame with exactly `sandbox="allow-same-origin allow-scripts allow-forms"` (no `allow-popups`), to be pinned by a test.
The host passes `?theme=&palette=&locale=`; a bundle that posts `idaria:plugin-ui:ready` gets later changes as
`idaria:plugin-ui:appearance` messages (both directions pinned to the origin and to the frame's window) and keeps its
state; a bundle that never announces itself is reloaded with a new `src`. The host sets `data-theme`, `data-palette`
and `lang` on the plugin document on load and on every change. It answers `/bot-api/_harness/plugin-ui.css` and its
alias `admin-ui.css` itself: the kernel's sheet, then its host theme, which sets only roles of `host-theme-roles.json` v1 on
`:root, :root[data-palette]` with `light-dark()` values and sets `--harness-admin-max-width: none`; its fonts come from
the host's own origin, so they pass the bundle CSP `font-src 'self'`. The host frame shows the page title and the
disclosure; a plugin UI renders no title of its own. Bundle serving, the stylesheet and its drift check are
[BLD-10](builder.md#bld-10). Known deviation: see [#2929](https://github.com/byte5ai/idaria/issues/2929).
*Source: ADR 0066; ADR 0367.*

## Builder workspace

<a id="wui-22"></a>**WUI-22** — Store detail offers Builder editing only when the current administrator has a source draft
(`has_builder_draft`), and template proposals only when the plugin exposes templates. The publish dialog shows the
generated package's manifest (permissions included) against the installed one, and says when the installed manifest
is unavailable. The Publish gate counts a missing test credential as such, not as "Last build must succeed". A declined
preview turn renders a localized system notice from the `declined` outcome, live (`turn_declined`) and on replay
(`status: 'declined'`); no localized text is stored. The setup editor edits field text (label, help) in the current UI
locale and keeps an existing translation in the other locale (`label_localized`, `help_localized`); the workspace
commits text on blur. Known deviation: see [#2930](https://github.com/byte5ai/idaria/issues/2930).
*Source: ADR 0230; ADR 0236; ADR 0237; ADR 0239.*

## Language

<a id="wui-23"></a>**WUI-23** — Everything a user can read goes through the message catalogue (JSX text, placeholders,
`aria-label`, `title`, errors, empty states); an `ApiError` message is never the primary UI text, and nothing formats
with a fixed locale or zone (`useFormatter()`). Catalogues are JSON files per namespace and locale
(`messages/{de,en}/<ns>.json`) with the same keys, edited in pull requests, no translation service. Locale resolution:
the `NEXT_LOCALE` cookie, then `Accept-Language` (off with `WEB_AUTO_DETECT_LOCALE=false`), then `DEFAULT_LOCALE`. CI
runs `i18n:check` (namespaces, missing and extra keys, empty or non-string values). Named exceptions, not precedents:
`global-error.tsx` has fixed text in both languages (the intl provider may be what failed), and personality, tool and
prompt templates are agent content, not UI chrome. Notices the client renders itself follow the UI language, not the
message language. Known deviation: see [#2931](https://github.com/byte5ai/idaria/issues/2931). The manifest and desktop string rules are
[PLG-39](plugin-platform-services.md#plg-39).
*Source: ADR 0159; ADR 0332.*
