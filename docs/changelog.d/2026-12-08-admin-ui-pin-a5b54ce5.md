### Operator UI: plugin tables in the user-purge preview

`admin-ui.json` now pins `byte5ai/idaria-admin` at `a5b54ce5` (idaria-admin#89). The user-purge preview and result list every plugin table with its state (reached, unreachable with the kernel's reason, undeclared, declaration pending), and `plugin_data_busy` and `plugin_data_purge_failed` get readable messages (ADR 0426).
