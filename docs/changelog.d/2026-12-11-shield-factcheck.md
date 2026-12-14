### Changed — "privacy guard" is the Privacy Shield, the "verifier" is the fact check, in code, schema, API and environment (2026-12-11)

**Breaking.** The code follows the glossary for the two safety functions, as a hard cut with no
alias. The steps for administrators, plugin authors and clients of `/api/public/v1` are in
`docs/upgrading.md`; the decision record follows with the pull request that merges the wave.

- **Plugin ids and packages:** `@idaria/plugin-privacy-guard` is
  `@idaria/plugin-privacy-shield` (`packages/harness-plugin-privacy-shield`), `@idaria/verifier`
  is `@idaria/fact-check` (`packages/harness-fact-check`). The kernel moves the stored state
  before the installed registry loads (`src/plugins/safetyPluginRename.ts`): the entry and
  configuration in `installed.json`, the uninstall mark, the vault scope. Deny-list, cleared
  fields and an `enforce` fact check survive the update; `test/safetyPluginRename.test.ts`
  proves it.
- **Migrations:** core `0157_privacy_shield_fact_check.sql` moves both plugin ids in
  `agent_plugins` and the grant tables, the stored `_privacy_mode` value (`guarded` →
  `shielded`) and the fact check's setup keys (`verifier_*` → `fact_check_*`). Knowledge-graph
  series `0043_fact_check_tables.sql` renames `verifier_verdicts` and
  `verifier_contradictions` to `fact_check_verdicts` and `fact_check_contradictions` with their
  indexes and sequences and moves `token_usage.source` (`verifier` → `fact-check`). Memory
  series `0002_chat_session_fact_check_keys.sql` moves the message keys `verifier` and
  `verifierBlocked` of stored chat sessions. An image rollback across them is not possible;
  restore the backup instead.
- **Environment:** `IDARIA_PRIVACY_FORCE_GUARDED` is `IDARIA_PRIVACY_FORCE_SHIELDED`; the seven
  `VERIFIER_*` variables are `FACT_CHECK_*`. The kernel refuses to boot while an old one is set
  and names the new one (`src/retiredSafetyEnv.ts`). A stored old setup key refuses the fact
  check's activation with `config_key_retired`; a write of the mode `guarded` is refused.
- **Public API and stream:** the event `verifier` is `fact-check`, the field `verifier` is
  `factCheck`, `answerSource: "verifier-blocked"` is `"fact-check-blocked"`, also on
  `/api/public/v1`. The posture field `force_guarded` is `force_shielded`; the error codes
  `install.privacy_guard_required` and `privacy_guard_not_installed` say `privacy_shield`.
- **Contracts:** `@idaria/plugin-api` 2.0.0 (unreleased) exports `PrivacyShieldService`,
  `PRIVACY_FORCE_SHIELDED_ENV_VAR`, the mode `'shielded'`, `FactCheckEgressSummary`,
  `PrivacyFactCheckProjectionRequest`, `projectFactCheckText` and the stage `'fact-check'`.
  `@idaria/channel-sdk` exports the `FactCheck…` summary types, `SemanticAnswer.factCheck`,
  `composeFactCheckBlockedText`, `factCheckBlockedCause`, `factCheckSummaryHasEvidence` and
  the decoration `fact_check_badge`. `@idaria/llm-provider-api`: `ModelRole 'factCheck'`.
  Capability `factCheck@1`, turn hook `onFactCheckBlocked`, decision task
  `fact-check.evidence-judge`.
- **Kept on purpose:** the receipt key `verifierEgress` (receipts are hash-chained and signed,
  stored rows are not rewritten); audit rows; the other things called "verifier" (PKCE, SCRAM,
  Teams SSO, credential check, skill and plugin scanners, the receipt chain checker); generic
  guards (identity guard, SSRF guard, quality guard, …).
- **Guards:** `middleware/test/privacyShieldVocabularyGuard.test.ts` and
  `factCheckVocabularyGuard.test.ts` fail when a former word comes back;
  `retiredSafetyNames.test.ts` and `shieldFactCheckRenameMigration.pg.test.ts` prove the
  refusals and the migrations.
- **Follow-ups outside this repository:** the Operator UI (`byte5ai/idaria-admin`) and the
  channel and provider plugins read the renamed fields and have to ship in the same release.
