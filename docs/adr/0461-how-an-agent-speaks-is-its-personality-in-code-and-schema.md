# 0461 — How an agent speaks is its personality in code and schema; "persona" is gone, and a plugin has no identity

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, five records; only the names change, the rules stand.
  [ADR-0023](0023-facilitator-working-modes-settings-and-channel-readiness.md): the issue paths
  and rules of "§4 Persona bounds stay in the kernel".
  [ADR-0048](0048-one-ingest-pipeline-and-error-contract.md): the error code
  `package.persona_declared`.
  [ADR-0217](0217-character-sliders-are-target-levels-against-a-per-model-baseline.md): the
  field `persona_baseline` and the names `inferPersonaFamily`, `personaDelta.ts`,
  `basePersonas.ts`, `agentPersonaFamilies`.
  [ADR-0385](0385-a-workforce-plan-is-data-compiled-into-operator-route-calls.md) and
  [ADR-0400](0400-a-workforce-plan-shows-every-change-and-bounds-its-cost.md): the plan fields
  `agents[].persona`, `agents[].replace_persona_notes` and the proposal `persona_notes`.
  Other records use the word in prose (0014, 0015, 0022, 0043, 0060, 0064, 0089, 0159, 0216,
  0379); read "personality" for an agent's tone and "identity" for what a plugin does not have.

## Context and Problem Statement

The code used "persona" for three things. First, the settings that say how an agent speaks:
twelve axes from 0 to 100, a template name and free notes, stored in
`agent_identities.persona`, compiled into a `<persona>` section of the system prompt, and
carried by the identity route, agent templates and the workforce plan. Second, what a plugin
must not have: a manifest that gave a package a voice of its own was refused with
`package.persona_declared`. Third, how an agent appears in a place: the "web persona" of an
agent in the web chat, the "operator persona" that opens a system prompt.

The glossary of 2026-12-08 names the first thing **personality** and has no word "persona".
It says of a plugin that it is never an actor and has no identity. The owner decided on
2026-12-11 that the code follows the product words as a hard cut: old names disappear, with
no alias and no dual read. (The fourth use, "persona skill", is ADR-0460.)

## Decision Drivers

- One word per thing, and the word the operator reads in the product.
- "Persona" suggested a second character an agent can switch to. An agent has one identity
  and one personality; a working mode changes neither.
- No alias. A second accepted field name is a second contract.
- A client or a plugin that still sends the old name must get an answer that says what to
  change, and must not lose data without one.

## Considered Options

- **A — "personality" for the agent's settings, "identity" for what a plugin lacks; stored
  names renamed; old inputs refused by name**
- **B — Rename identifiers only; keep the column, the HTTP fields and the prompt tag**
- **C — "personality" for all three meanings**

## Decision Outcome

Chosen option: **A**.

1. **Storage.** Migration `0152_agent_identity_personality.sql` (core series) renames the
   column `agent_identities.persona` to `personality`. The JSON inside keeps its keys (`axes`,
   `custom_notes`, `template`). Applied migration files are not edited.
2. **Only this block is renamed.** `verbosity` and `quality` stay separate fields beside it,
   and "character" stays the name for personality and quality together
   (`AgentIdentityCharacter`, the character sliders of ADR-0217).
3. **The prompt section is `<personality>`.** `composePersonalitySection` writes the tag; the
   section order is instructions, personality, boundaries, sycophancy. The compiled prompts
   stored on the identity row are a cache: `recomposeStaleIdentities` recompiles every row
   whose text differs when the kernel starts. Every agent's system prompt therefore changes
   once, at the first start after the update.
4. **HTTP fields.**
   - `GET` and `PUT /api/v1/operator/agents/:slug/identity`: `personality` and
     `personality_baseline: { family, axes }`. The `PUT` replaces the whole identity and drops
     fields it does not know, so a body that still carries `persona` is refused with
     `400 identity_field_renamed` and nothing is stored.
   - Facilitator contract (`422 facilitator_contract_violation`): issue paths
     `personality.axes.<axis>` and `personality.custom_notes`, rules
     `personality_axis_above_bound` and `personality_axis_below_bound`.
   - Agent templates (list, prefill, export): `personality`.
   - Workforce plan: `agents[].personality`, `agents[].replace_personality_notes`, and the
     change fields `personality` and `personality_notes`. The plan schema is strict, so a plan
     with the old keys is rejected; the generator's prompt asks the model for the new keys.
5. **Plugin manifest.** An agent template carries `agent_templates[].personality`. A template
   that still carries `persona` rejects the manifest with a message that names the new key
   (`readAgentTemplates`). The kernel reads no alias and rewrites no manifest on load. Upload,
   install and boot carry that message to the person, as ADR 0460 point 3 describes
   (`package.retired_manifest_name`, `install.retired_manifest_name`, activation code
   `manifest_name_retired`).
6. **A plugin has no identity.** The refusal codes are `package.identity_declared` (upload)
   and `install.identity_declared` (install). The refused manifest keys are unchanged:
   `persona`, `speaker`, `personality` and `system_prompt`, at the top level and under
   `identity`. `persona` stays in that list because it is what an old package declares.
   `agent_templates[].personality` is another path and is allowed.
7. **Where an agent appears, it has an identity.** Comments and test helpers say "web
   identity" and "operator identity" (`webIdentityDelivery`); `composeCliSystemPrompt` takes
   an `identity`.
8. **The old word stays where it is detected.** Four lists name what a third party may still
   send and keep `persona` next to `personality`: the manifest keys of point 6, the frontmatter
   keys and phrases a working mode must not contain (`workingModeIdentity.ts`), the request
   fields a working-mode request must not carry (`WORKING_MODE_IDENTITY_FIELDS`), and the
   retired keys of a Plugin Builder draft (`RETIRED_SPEC_KEYS`, which now also refuses
   `personality`).
9. **Exports.** `@idaria/orchestrator`: `inferPersonalityFamily`, `PersonalityModelFamily`,
   `UNKNOWN_PERSONALITY_FAMILY`, `CLAUDE_PERSONALITY_TIERS`, `ClaudePersonalityTier`,
   `VENDOR_PERSONALITY_FAMILIES`, `VendorPersonalityFamily`. Kernel modules:
   `personalityCompose.ts`, `personalityDelta.ts`, `basePersonalities.ts`,
   `builder/personalityTemplates.ts`, with `PersonalityConfig`, `PersonalityAxes` and their
   schemas. `@idaria/plugin-api` and `@idaria/channel-sdk` export no symbol with the word;
   only comments changed there.
10. **Audit.** The builder audit action is `personality_updated`. Rows written before keep
    `persona_updated`: audit history is not rewritten.
11. **A guard keeps the word out.** `middleware/test/personaVocabularyGuard.test.ts` fails when
    "persona" comes back outside a short list of files that each state their reason and the
    number of lines. `personal…`, `impersonat…` and `person` before a capital letter never
    match.

### Consequences

- 🟢 **Good:** the editor, the API, the column and the prompt use the operator's word, and
  "a plugin has no identity" reads as the rule it is.
- 🔴 **Bad:** breaking for every client of the identity, template and workforce routes. The
  Operator UI (`byte5ai/idaria-admin`) has to switch in the same release; behind the old UI the
  kernel refuses every identity save that carries the old field.
- 🔴 **Bad:** an installed plugin whose agent templates carry `persona` no longer loads until
  its manifest says `personality`.
- 🔴 **Bad (accepted residual risk):** no rollback across migration `0152`. If the
  self-updater rolls the image back after the migration ran, the older kernel selects
  `agent_identities.persona` and fails on every identity read. The fix is forward: install
  the release again.
- ⚪ **Neutral:** every agent's system prompt changes once (the tag). The provider's prompt
  cache misses once per agent. Turns that run before the boot pass has finished still use the
  old text.
- ⚪ **Neutral:** a workforce plan drafted before the update carries the old keys and is
  rejected; ask for the plan again.
- ⚪ **Neutral:** the schema CI's second pass skips the migrations that name the old column
  (`0006`, `0053`, `0059`, `0063`), by the `renames-column` rule of
  `middleware/scripts/migration-reapply-skips.mjs`.
- ⚪ **Neutral:** the files without an importer in `src/` (`personalityTemplates.ts`,
  `agentMdFrontmatter.ts`) are renamed like the rest. Removing them is a separate decision.

## Pros and Cons of the Options

### A — personality, identity, stored names renamed, old inputs refused by name

- 🟢 The glossary's two words, each for its own thing.
- 🔴 About twenty HTTP names change at once.

### B — Identifiers only

- 🟢 No migration and no API break.
- 🔴 The operator's API and the prompt keep the word the product dropped; the code would
  translate between two names at every boundary.

### C — "personality" for all three meanings

- 🟢 One replacement, mechanically.
- 🔴 `package.personality_declared` would say a plugin lacks a tone. What it lacks is being
  an actor at all, and the glossary's word for that is identity.

## More Information

- Code: `middleware/migrations/0152_agent_identity_personality.sql`,
  `middleware/src/platform/agentIdentityStore.ts`,
  `middleware/src/plugins/{personalityCompose,personalityDelta,basePersonalities,pluginBoundary,agentTemplateManifest,agentMdFrontmatter}.ts`,
  `middleware/src/plugins/builder/{agentSpec,personalityTemplates}.ts`,
  `middleware/src/services/{agentIdentityPrompt,facilitatorContract}.ts`,
  `middleware/src/routes/{operatorAgents,agentTemplates}.ts`, `middleware/src/workforce/`,
  `middleware/packages/harness-orchestrator/src/personalityFamily.ts`.
- Tests: `middleware/test/personaVocabularyGuard.test.ts` (the guard and the rejected template
  key), `personalityCompose.test.ts`, `personalityDelta.test.ts`,
  `agentIdentityStore.pg.test.ts`, `operatorAgentsIdentityRoutes.test.ts` (the refused old
  field), `facilitatorNeutrality.test.ts`, `workforcePlan.test.ts`, `pluginBoundary.test.ts`.
- The acceptance matrix in `idaria-agent-facilitator` names the rules `persona_axis_*`; it
  follows.
- The other meaning of the old word: [ADR-0460](0460-a-skill-an-agent-works-by-is-a-working-mode-in-code-and-schema.md).
- Upgrade notes: [`docs/upgrading.md`](../upgrading.md), "persona is personality".
