### Changed — the plugin kind `system-module` is `system-function` (2026-12-11)

**Breaking.** The manifest kind for infrastructure of idaria follows the glossary word
"system function" (ADR 0459, on top of ADR 0465): `PluginKind` and `PLUGIN_KINDS` say
`system-function`, and so do the nine built-in manifests. Identifiers and files follow
(`platform/systemFunctionTools.ts`, `systemFunctionOnlyService`, `callerIsSystemFunction`),
as do the logs and refusal texts. Four codes change their value:
`install.system_function_confirmation_required`, `becomes_system_function`,
`agent_envelope.not_system_function`, `model_passthrough.not_system_function`. Hard cut, no
alias: `system-module` is one more row of the retired-kind table of ADR 0458, so a package
that still declares it is refused by name and never loads (installed: `errored` /
`kind_retired`; upload `422 package.retired_kind`; install `422 install.retired_kind`), is
listed in the store with `retired_kind: "system-module"`, and is repaired by installing a
version that declares `system-function`, without a restart. The Dev Platform and the UI
orchestrator stop at the kernel update until their current version is installed; see
`docs/upgrading.md`. No migration: the kind is not stored in the database. `@idaria/plugin-api`
changes in doc comments only. `test/systemFunctionVocabularyGuard.test.ts` keeps the old name
out of `middleware/src`, `middleware/packages` and `middleware/test`. The Operator UI
(`byte5ai/idaria-admin`), the hub and the plugin repositories follow in their own
repositories; the UI must ship in the same release.
