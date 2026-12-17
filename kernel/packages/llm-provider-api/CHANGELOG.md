# Changelog — `@idaria/llm-provider-api`

The SDK-free LLM provider contract a wire-format adapter or provider plugin compiles against.
Two numbers move together: the package version (npm) and `LLM_PROVIDER_API_VERSION`, the contract
version a plugin manifest is checked against at install. SemVer is over the exported type surface
(PLG-35). Versions before 0.4.0 were not recorded here; their history is in the git log.

## 0.4.0 (contract 2.1.0) — 2026-12-17

**Minor.**
- `ProviderQuirks.api?: 'chat-completions' | 'responses'` (manifest `quirks.api`) picks the OpenAI
  endpoint the OpenAI adapter calls. Absent: `responses` for the provider id `openai`,
  `chat-completions` for every other id. Optional, so existing descriptors and manifests are
  unchanged (MOD-62).
- `isOpenAiReasoningModel` matches every GPT generation from 5 on (`gpt-6.1-sol` included), not
  only `gpt-5*`. Behaviour change for every caller: such models now get a requested effort and lose a
  non-default `temperature`, in the native OpenAI adapter and in the ChatGPT subscription adapter.
  The exported types are unchanged.
