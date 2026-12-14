### Changed — the published kernel image no longer bundles the Claude CLI (2026-12-14)

**Behaviour change for subscription agents.** `publish-images` and the pull-request image check
now build `idaria-middleware` with `INSTALL_SUBSCRIPTION_CLIS=false` (the Dockerfile default), so
no released image redistributes the proprietary Claude CLI (#2944, MOD-12). After the update, an
agent on the Claude subscription (`claude-cli`) answers again once an administrator installs the
CLI under System → LLM access in the admin UI, which puts it into `CLI_TOOLS_DIR` on the persisted
volume, or runs a derived image built with `--build-arg INSTALL_SUBSCRIPTION_CLIS=true`; both are
in `docs/deployment.md`, and `docs/upgrading.md` has the upgrade note. Sign-ins live in
`/data/claude-cli` and survive. The Dockerfile comment no longer claims a compose file enables the
switch. API-key agents are not affected; no new environment variable.
