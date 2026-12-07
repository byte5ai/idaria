### Changed — `TigrisStore` and `isNotFound` move into `@idaria/plugin-api` 1.121.0 (ADR 0405, #2493) (2026-12-07)

The contract of the `tigrisStore` service (`TigrisStore`) and its not-found check (`isNotFound`)
move from `@idaria/diagrams` into `@idaria/plugin-api`, which goes to 1.121.0. This implements
ADR 0405 decision 2: a plugin that needs a symbol from a kernel package gets it from one of the
four SDK packages on npm. `idaria-channel-teams` is the plugin that imports both; with this
release it builds without a core checkout for them. `@idaria/diagrams` re-exports both
symbols, so kernel code and older plugin builds keep working; nothing runs differently.
