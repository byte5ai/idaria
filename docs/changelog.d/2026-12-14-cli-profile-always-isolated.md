### Changed — the Claude CLI profile is always isolated (2026-12-14)

**Breaking for `IDARIA_CLI_PROFILE=inherit`.** Every Claude CLI spawn now runs in the isolated profile (`HOME` and
`CLAUDE_CONFIG_DIR` = a directory holding only the subscription login), so no `~/.claude/CLAUDE.md` of the host can
reach the model (#2835, MOD-18). The mode `auto` no longer falls back to the inherited home when the login sits in the
macOS keychain; there the administrator signs in once more in Settings, and the boot log says so. The value `inherit`
was removed and refuses the boot by name (`inherit was removed (#2835)`) instead of being ignored; `auto` (default) and
`isolated` still parse and mean the same. If the boot cannot prepare the profile, every CLI spawn is now refused
(`CliProfileUnavailableError`) instead of running in the host's environment, and so are the subscription login and
logout in Settings. Server images set `CLAUDE_CONFIG_DIR` and are unaffected. `kernel/.env.example`,
the handoff doc §10 and `docs/upgrading.md` describe the change. The exported type `CliProfileMode` of
`@idaria/orchestrator` and the `mode` input of `decideCliProfile` are gone.
