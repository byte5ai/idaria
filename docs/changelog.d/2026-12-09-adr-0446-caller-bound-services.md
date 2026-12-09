### Plugin-facing kernel services bind to the caller (ADR 0446)

`tigrisStore`, `channelDirectoryRegistry`, `uiRouteCatalog` and `canvasOutputRegistry` reach a
plugin as a facade minted per calling plugin, and `conductorAwaitResolver@2` replaces the first
major. The object store serves a plugin only its own key space (`plugins/<encoded id>/`, for
`@idaria/channel-teams` its attachment prefix: setup field `teams_attachment_key_prefix`, else
`TEAMS_ATTACHMENT_KEY_PREFIX`; the uninstall and user purges read the same source). Migration
0150 (`plugin_kept_object_key_prefixes`): a prefix of that setup field that stops being current
(field changed, plugin uninstalled) is recorded, and the plugin data purge (ADR 0425) and the user
purge (ADR 0426) read it next to the current one; a change or uninstall whose record fails is
refused. A prefix with an empty, `.` or `..` segment, a backslash or a control character names no
key space. A channel
plugin registers a directory only for a channel type it holds, and the kernel drops its entries on
deactivation. The UI route catalogue and the canvas lookup are read-only (`list`, `has`). An
approval answered in a chat names the channel user; the kernel resolves the person through the
account link or the directory, and only for an await of the plugin's own channel type.
**Breaking for the Teams channel:** `conductorAwaitResolver@1` is no longer registered; approval
cards answer that the Conductor is not available until `@idaria/channel-teams` is updated to the
version that uses `@2`. Kernel and plugin ship together. A refused call throws
`PluginServiceRefusedError` and logs a `[security-audit]` line. A configured Teams prefix that
overlaps `plugins/`, `web-chat/`, `documents/` or `default/` names no key space, also for the
plugin-data deletion. No manifest may take the kernel's caller id `@idaria/core`;
the Builder linter also refuses the ids of bundled modules as a draft id, and a Builder preview
runs under its own caller id (`builder-preview:<draft id>`). A role that lists one person under two addresses (mail and UPN) counts both as
answered when that person approves. `@idaria/plugin-api` 1.139.0 and
`@idaria/channel-sdk` 0.4.0; `idaria-channel-teams` 0.58.0 is the first plugin on `conductorAwaitResolver@2`.
