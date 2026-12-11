### Removed — the plugin kind `extension` is gone (2026-12-11)

**Breaking.** The kernel no longer knows the manifest kind `extension` (ADR 0458): it left
`PluginKind` and `PLUGIN_KINDS`, and `effectiveKind`, which read it as `system-module`, is
deleted. A package that still declares the kind is refused by name and never loads: an
installed one is recorded `errored` with `kind_retired` and a message that names the kind to
update to (`system-function` or `model`), an upload answers `422 package.retired_kind`, an install
`422 install.retired_kind`. The store still lists such a package (`retired_kind` on the
record, readiness `kind_retired`), and it blocks its id: a built-in plugin of the same id does
not run in its place. Installing the current version starts the plugin without a restart and
keeps the grants both versions declare; a plugin that was inactive stays inactive and is not
started, and one blocked for another reason keeps that block. To free a blocked built-in id, uninstall the plugin and then remove its package. A hub version of that kind is no longer listed. The plugin egress
guard counts only kind `model` as a model plugin; the fallback for manifests with an
`llm_provider:` block is removed. Kind `agent` is unchanged. Before updating, install the
current version of every plugin that is still of kind `extension` ("Legacy" chip), the model
plugins first; see
`docs/upgrading.md`. No migration. The rules are PLG-125 to PLG-130 in
`docs/areas/plugin-platform.md`; PLG-8, PLG-55 and ADR 0014 no longer describe the kind as read. The Operator UI (`byte5ai/idaria-admin`) and the hub follow
in their own repositories.
