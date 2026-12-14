### Area spec plugin-platform back under its word budget

#3044 grew rule PLG-11 in `docs/areas/plugin-platform.md` to 4,038 words, over the 4,000-word budget that `kernel/test/adrIndexGuard.test.ts` enforces, so the guard failed on `main` and in every pull request. The rule now says the same in fewer words: `ctx.llm` on a non-default provider comes from the kernel's provider pool, never the plugin's vault; no pool provider and `claude-cli` fail with `LlmServiceUnavailableError`; a descriptor cannot override the resolved model or clamped token cap.
