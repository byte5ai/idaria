### Fixed — model contract: gate refusals, contract version 2.0.0, same-provider fallback (2026-12-14)

**Breaking for provider plugins:** `LLM_PROVIDER_API_VERSION` is now `2.0.0`. The rename of the exported `ModelRole`
members in #2978 (`'orchestrator'` → `'agent'`, `'subagent'` → `'helper'`, `'verifier'` → `'factCheck'`, no alias) is a
breaking change to an exported type, which the contract rule answers with a major bump (#2830). The security screener
no longer reports a turn `unscreenable` and lets it proceed when its model call was refused by the model-call gate
(not covered, refused, kill switch, no scope); it rethrows the refusal and the turn fails (#2829). The agent runtime's
same-provider fallback, streamed and buffered, now hops only on `model_not_found`, `rate_limit` and `overloaded`, not on
`auth` or `unreachable`, which would fail the second model on the same provider just the same (#2831). MOD-2 and MOD-6
state the new behaviour.

The package `@idaria/llm-provider-api` goes from `0.2.0` to `0.3.0` (its sources changed, ADR 0405; a breaking change
under `0.x`).
