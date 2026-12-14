### Fixed — plugin `ctx.llm` uses the kernel's provider credentials (2026-12-14)

When a non-model plugin's `ctx.llm` ran on a provider other than the Anthropic default (pinned per
plugin or set globally), it read that provider's API key from the plugin's own vault scope, against
ADR 0017 and ADR 0215. It now gets the provider from the kernel's provider pool
(`llmProviderPool`), which reads the kernel credential scope that the LLM access page writes and
picks up key rotations; keyless providers and OAuth logins work as they do for the agent runtime. A
key that exists only in a plugin's own scope is no longer used: such a call fails with
`LlmServiceUnavailableError` until the administrator enters the key under LLM access. The
subscription CLI (`claude-cli`) is refused as a `ctx.llm` backend, because it does not apply the
token cap. A provider descriptor's `extraBody` no longer overrides `model`, `messages` or the
output-token cap of a request in the OpenAI-compatible adapter, so the model the accessor resolved
and the cap it clamped are the ones sent (PLG-11, MOD-1, #2787). The Anthropic default still goes through the shared `llm` service. No
environment variable or migration changes.
