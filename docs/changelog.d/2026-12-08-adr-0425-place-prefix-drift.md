### Fixed — plugin data: a shorter foreign prefix no longer hides a plugin's own table (#2682)

`place()` in `middleware/src/platform/pluginDataAttribution.ts` listed a relation as
`unattributed` whenever it also lay under the `plg_` prefix of any other known, uninstalled id,
even when the plugin's own applied migration creates it. ADR 0425 D1 attributes such a name by
evidence, and ADR 0426 D1 gives a name to the longest matching prefix: a shorter one never takes
it. The check now uses `prefixClaimantsOf`, so only a longer (or the same folded) prefix of
another known id keeps an evidence-backed name include-only. Effect on the purge's reach: a
table like `plg_acme_tool_x_votes`, created by `@acme/tool-x`'s applied migration, no other
catalog plugin claiming it and `@acme/tool` known but not installed, is now attributed and
dropped by `@acme/tool-x`'s plugin data purge instead of kept unless included. An installed
shorter-prefix plugin still makes it `contested` (`installed_prefix`); another catalog plugin's
migration or declaration still makes it `contested` (`claimed`).
