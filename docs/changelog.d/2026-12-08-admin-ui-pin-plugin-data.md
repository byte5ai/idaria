### Admin UI: plugin data an uninstall left behind, adopt existing data on a SQL grant

The admin UI pin moves to idaria-admin `834dff63` (idaria-admin#80, also carrying #76/#78). Under Capabilities → Plugin data an operator sees what uninstalled plugins left (tables, archetype schema, kernel rows, memory trees, files) and deletes it in a previewed, audited step (ADR 0425). A SQL grant over existing data asks before the plugin adopts it.
