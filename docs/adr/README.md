# Architecture Decision Records

This directory holds the architecture decisions **in force** behind idaria: one short record per
decision, with the problem, the options that were really weighed, the choice and the risks we
accepted. The rules that implement a decision live in the [area specs](../areas/README.md);
numbers that left this directory are in [`REDIRECTS.md`](REDIRECTS.md).
[Docs state what holds: ADRs record decisions, area specs hold the rules](0451-adrs-record-decisions-area-specs-hold-the-rules.md) decides this shape.

Everything here holds. There is no status: the pull request that adds or changes an ADR is its
proposal, and merging it makes it true.

## When a decision gets an ADR

An ADR records one decision with real alternatives and a lasting trade-off that is at least one
of: cross-cutting, an externally visible contract, hard to reverse, a security or privacy
posture, an accepted residual risk. Strip the function names, paths and error codes: if what is
left is still worth arguing about a year from now, it is a decision. A fix that chooses between
real alternatives gets one; a fix with one sensible solution does not, and a rule without a
decision of its own goes into the area spec.

## Writing an ADR

1. Copy [`0000-template.md`](0000-template.md) to the next free number,
   `NNNN-short-kebab-title.md`.
2. Fill in Context, Considered Options, Decision, Consequences and the Rules it implements. At
   most 700 words; no file paths, no internal function or class names, no error-code lists
   (they belong in the area spec). Public contract names are fine.
3. Add its rules to the area spec in the same pull request, link the ADR from the spec's
   **Decisions** line, and add a row to the index below.

## Changing or removing an ADR

- **A changed decision is edited in place** under its number: the old approach moves into
  "Considered Options" with the reason it lost, and "Changes" gets a line (date, pull request,
  why).
- **A decision that no longer holds is deleted;** `REDIRECTS.md` gets a row naming what
  replaced it, with a link to its last text in git history.
- **Numbers are permanent.** Records that hold the same decision fold into the lowest number.
- Loosening a security, privacy or auth rule in a spec also changes the ADR that records the
  posture; tightening or clarifying a rule does not.

`kernel/test/adrIndexGuard.test.ts` checks the index, the budgets, that every ADR is linked
from an area spec, and that every redirect resolves.

## Index

| #    | Decision | Date | Areas |
| ---- | -------- | ---- | ----- |
| 0001 | [Plugins are distributed as SHA-256-pinned ZIP packages through dumb plugin sources](0001-plugin-distribution-via-signed-zip.md) | 2026-06-03 | [plugin-platform](../areas/plugin-platform.md) |
| 0002 | [The open-source kernel is released under the MIT licence](0002-mit-license-for-oss-core.md) | 2026-06-03 | [product-docs](../areas/product-docs.md) |
| 0003 | [Services are capabilities: an empty kernel, one active provider per capability, reached only by manifest declaration](0003-capability-based-multi-provider-middleware.md) | 2026-06-03 | [plugin-platform](../areas/plugin-platform.md), [models](../areas/models.md) |
| 0004 | [Agent memory is a knowledge graph on Postgres with vector search](0004-knowledge-graph-as-memory-substrate.md) | 2026-06-03 | [memory](../areas/memory.md) |
| 0005 | [An agent's write is previewed and confirmed before it reaches a system of record](0005-two-phase-confirmation-for-writes.md) | 2026-06-03 | [turn-pipeline](../areas/turn-pipeline.md), [auth](../areas/auth.md) |
| 0007 | [Client ID Metadata Documents coexist permanently with manual OAuth clients](0007-mcp-client-id-metadata-documents.md) | 2026-07-30 | [auth](../areas/auth.md), [mcp](../areas/mcp.md) |
| 0012 | [Agents are virtual employees; no orchestrator agent](0012-agents-are-virtual-employees.md) | 2026-11-19 | [agent-model](../areas/agent-model.md) |
| 0013 | [Speaker stamping, one typed emitter and a fail-closed identity guard](0013-speaker-stamping-and-identity-guard.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [turn-pipeline](../areas/turn-pipeline.md), [channels](../areas/channels.md) |
| 0014 | [Plugins are only the delivery form; one manifest kind per plugin](0014-plugins-are-only-the-delivery-form.md) | 2026-11-19 | [plugin-platform](../areas/plugin-platform.md) |
| 0015 | [Agent blueprints, delivered by blueprint plugins](0015-agent-archetypes-and-archetype-plugins.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md) |
| 0016 | [Least privilege by default; everything inside one agent's envelope](0016-least-privilege-and-the-agent-envelope.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [auth](../areas/auth.md) |
| 0017 | [Every model call passes the kernel's model gateway inside an execution context; plugins get no raw model access](0017-model-gateway-and-execution-contexts.md) | 2026-11-19 | [plugin-platform](../areas/plugin-platform.md), [models](../areas/models.md) |
| 0018 | [Consultation instead of delegation between agents](0018-consultation-instead-of-delegation.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [turn-pipeline](../areas/turn-pipeline.md) |
| 0019 | [Discretion is information flow control: labels at entry, a flow rule at every egress](0019-discretion-as-information-flow-control.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [privacy](../areas/privacy.md) |
| 0020 | [Agents act unasked only through bounded triggers; there are no heartbeats](0020-proactive-agents-with-bounded-triggers.md) | 2026-11-19 | [agent-model](../areas/agent-model.md) |
| 0021 | [Deterministic first, side channels for data, natural chat answers](0021-deterministic-first-side-channels-and-uncluttered-answers.md) | 2026-11-19 | [agent-model](../areas/agent-model.md), [turn-pipeline](../areas/turn-pipeline.md), [privacy](../areas/privacy.md) |
| 0022 | [Native moderators: a blueprint delivered by a blueprint plugin, with neutrality enforced by the kernel](0022-native-facilitators-as-an-archetype-plugin.md) | 2026-11-19 | [facilitators](../areas/facilitators.md) |
| 0034 | [No session-scoped Postgres state on the shared pool; a notification is only a hint](0034-no-session-state-behind-a-transaction-pooler.md) | 2026-11-20 | [memory](../areas/memory.md) |
| 0036 | [Agent names are not personal data; a human's name vetoes the exemption](0036-agent-names-are-not-personal-data.md) | 2026-11-24 | [agent-model](../areas/agent-model.md), [privacy](../areas/privacy.md) |
| 0040 | [Private knowledge stays private: one graph read boundary per turn binds every read path](0040-one-graph-read-boundary-per-turn.md) | 2026-11-24 | [turn-pipeline](../areas/turn-pipeline.md), [memory](../areas/memory.md) |
| 0044 | [Plugins read the graph, memory and the kernel's pool only through bounded services](0044-plugins-read-the-graph-through-bounded-services.md) | 2026-11-25 | [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md) |
| 0049 | [The plugin SDK is versioned by its type surface and published to npm; `compat.core` is enforced where a package comes in](0049-plugin-api-semver-snapshot-and-compat-core.md) | 2026-11-25 | [plugin-platform](../areas/plugin-platform.md) |
| 0050 | [Plugin database access is declared, granted by the administrator, and migrated by the kernel's one runner](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md) | 2026-11-25 | [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md) |
| 0052 | [Every route needs a session unless the kernel's closed list or an administrator's grant opens its path](0052-plugin-routes-auth-modes-and-public-path-grants.md) | 2026-11-25 | [plugin-platform](../areas/plugin-platform.md), [auth](../areas/auth.md) |
| 0055 | [An agent's computer is a Docker container per scope, off by default, with wired limits and a command floor](0055-agent-computer-is-a-docker-sandbox-per-scope.md) | 2026-11-25 | [builder](../areas/builder.md) |
| 0058 | [Builder drafts belong to one administrator; a draft is installed through the same ingest as an uploaded ZIP](0058-builder-drafts-owner-scoped-and-installed-through-the-upload-ingest.md) | 2026-11-25 | [builder](../areas/builder.md) |
| 0065 | [A plugin may propose to extend itself; the kernel refuses any widening, and an administrator can only narrow](0065-plugin-self-extension-is-operator-gated-and-non-escalating.md) | 2026-11-25 | [builder](../areas/builder.md) |
| 0066 | [A plugin UI is a static bundle in a same-origin frame, styled only through the kernel's vocabulary and themed by the host](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md) | 2026-11-25 | [builder](../areas/builder.md), [web-ui](../areas/web-ui.md) |
| 0070 | [The fact check binds verdicts to excerpts; `enforce` is a delivery gate that fails closed](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md) | 2026-11-25 | [turn-pipeline](../areas/turn-pipeline.md) |
| 0072 | [Chat stream: `text_delta` is a preview, `done` is authoritative, new fields are additive](0072-chat-stream-events-done-is-authoritative.md) | 2026-11-25 | [turn-pipeline](../areas/turn-pipeline.md), [channels](../areas/channels.md) |
| 0083 | [One neutral model contract; vendor SDKs live only in wire-format adapters](0083-neutral-llm-contract-and-wire-format-adapters.md) | 2026-11-25 | [models](../areas/models.md) |
| 0089 | [AI disclosure is computed behind the model, in the outgoing contract, and only an administrator can switch it off](0089-ai-disclosure-in-the-outgoing-contract.md) | 2026-11-25 | [privacy](../areas/privacy.md), [channels](../areas/channels.md) |
| 0092 | [Privacy posture: `guarded` by default, bypass by the tool's owner, one org clamp that fails closed](0092-privacy-postures-bypass-and-org-clamp.md) | 2026-11-25 | [privacy](../areas/privacy.md) |
| 0094 | [Privacy Shield: tool results stay behind a data-plane boundary, the model works on a digest](0094-privacy-shield-data-plane-boundary.md) | 2026-11-25 | [privacy](../areas/privacy.md) |
| 0101 | [API keys are a second authentication method: one shared implementation, a service identity per key, exact scopes](0101-api-keys-as-second-authentication-method.md) | 2026-11-25 | [auth](../areas/auth.md), [channels](../areas/channels.md) |
| 0102 | [Credential keychain: the broker stamps the secret onto the request; only the owner approves an ask](0102-credential-broker-stamps-secrets-and-owner-only-asks.md) | 2026-11-25 | [auth](../areas/auth.md) |
| 0106 | [Administrator sessions: a stateless signed cookie, one evaluation function, revocation by a per-user version](0106-operator-sessions-stateless-jwt-with-server-side-revocation.md) | 2026-11-25 | [auth](../areas/auth.md) |
| 0107 | [Org security postures: three levels, tighten-only, inbound screening outside the model, fail-open with evidence](0107-org-security-postures-tighten-only-inbound-screening.md) | 2026-11-25 | [auth](../areas/auth.md) |
| 0108 | [Outbound requests: the rule follows who chose the URL; untrusted targets are checked at connect time](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md) | 2026-11-25 | [auth](../areas/auth.md), [mcp](../areas/mcp.md) |
| 0112 | [Secrets at rest: a namespaced encrypted vault and a separate keychain key; production refuses dev keys](0112-secret-vault-and-credential-keychain-two-master-keys.md) | 2026-11-25 | [auth](../areas/auth.md) |
| 0113 | [Sign-in providers share one contract, every account is an administrator, passwords are strict outside development](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md) | 2026-11-25 | [auth](../areas/auth.md) |
| 0115 | [Binary objects live in one optional S3-compatible store; metadata stays in Postgres](0115-binary-objects-in-an-optional-s3-compatible-store.md) | 2026-11-25 | [memory](../areas/memory.md), [builtin-tools](../areas/builtin-tools.md) |
| 0116 | [Context memory: one memory stack per chat context, four per-agent modes, fail-closed](0116-context-memory-modes-and-tiers.md) | 2026-11-25 | [memory](../areas/memory.md) |
| 0119 | [Schema changes are forward-only SQL files in independent series, applied at boot](0119-independent-migration-series-per-subsystem.md) | 2026-11-25 | [memory](../areas/memory.md) |
| 0131 | [Conductor: a pure engine decides the path, the kernel performs the steps](0131-conductor-pure-engine-decides-the-kernel-performs.md) | 2026-11-25 | [conductor](../areas/conductor.md) |
| 0134 | [One bot per agent per channel; its key routes exclusively and its credentials stay in the channel plugin](0134-agents-own-bots-on-channels.md) | 2026-11-25 | [channels](../areas/channels.md) |
| 0135 | [Channels are plugins behind one kernel contract; a channel type belongs to the plugin that claimed it first](0135-channel-plugin-contract-and-channel-type-ownership.md) | 2026-11-25 | [channels](../areas/channels.md) |
| 0143 | [The public MCP endpoint is stateless, dark by default, and a key reaches only the tools an administrator named](0143-public-mcp-endpoint-is-stateless-and-default-deny.md) | 2026-11-25 | [mcp](../areas/mcp.md) |
| 0150 | [The self-hosted stack is a three-service core from prebuilt images; every optional feature is an overlay file](0150-compose-minimal-core-with-opt-in-overlays-and-prebuilt-images.md) | 2026-11-25 | [deployment](../areas/deployment.md) |
| 0156 | [Self-update is notify-only by default; applying one is an opt-in sidecar, gated on the new version's health](0156-operator-triggered-self-update-through-an-isolated-updater.md) | 2026-11-25 | [deployment](../areas/deployment.md) |
| 0157 | [Every commit comes from a worktree and reaches `main` through a squash-merged PR; the rules live in the area specs](0157-spec-driven-workflow-and-worktree-discipline.md) | 2026-11-25 | [ci-process](../areas/ci-process.md) |
| 0158 | [Releases are tagged from Conventional Commits and published with their images and the latest flag](0158-tag-only-automated-releases-with-two-phase-publish.md) | 2026-11-25 | [deployment](../areas/deployment.md) |
| 0178 | [Stored attachments come only from channel adapters or the web chat's own upload route, and are bound to their chat at upload](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) | 2026-11-26 | [privacy](../areas/privacy.md), [channels](../areas/channels.md), [builtin-tools](../areas/builtin-tools.md) |
| 0190 | [A person's memory decision stands: retired turns, one promotion path, jobs merge only near-exact machine copies](0190-memorable-knowledge-promotion-and-merge-lifecycle.md) | 2026-11-26 | [turn-pipeline](../areas/turn-pipeline.md), [memory](../areas/memory.md) |
| 0211 | [stdio MCP servers run as their own OS user, out of reach of the kernel's secrets; the Compose stack ships them off](0211-stdio-mcp-servers-share-the-middleware-trust-domain.md) | 2026-11-26 | [mcp](../areas/mcp.md) |
| 0225 | [A channel account is linked to an idaria user only by the kernel, on an administrator-issued pairing](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md) | 2026-11-26 | [auth](../areas/auth.md), [channels](../areas/channels.md) |
| 0300 | [Entra directory people anchor channel identities and per-person tokens; they are not accounts](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md) | 2026-11-27 | [auth](../areas/auth.md), [channels](../areas/channels.md) |
| 0362 | [The product name is idaria: a hard cut with a one-time instance migration](0362-product-name-is-idaria.md) | 2026-11-29 | [product-docs](../areas/product-docs.md) |
| 0363 | [byte5's own instance runs released images on Azure; the Fly instance and its deploy script are retired](0363-byte5s-own-instance-runs-released-images-on-azure.md) | 2026-11-30 | [deployment](../areas/deployment.md) |
| 0364 | [idaria Admin lives in its own repository; the kernel pins a commit and publishes the image under the unchanged name](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md) | 2026-11-30 | [web-ui](../areas/web-ui.md), [deployment](../areas/deployment.md), [ci-process](../areas/ci-process.md) |
| 0384 | [An agent may lead a team, without authority, and ask its members](0384-an-agent-may-lead-a-team-of-agents.md) | 2026-12-04 | [agent-model](../areas/agent-model.md), [web-ui](../areas/web-ui.md) |
| 0389 | [Inviting an agent into a room lets the people in that room use it there](0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md) | 2026-12-04 | [agent-model](../areas/agent-model.md) |
| 0393 | [A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or a declared dependency](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) | 2026-12-07 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md), [turn-pipeline](../areas/turn-pipeline.md) |
| 0409 | [A turn's identity and state are the kernel's, out of plugins' reach; a plugin names the user only for a channel it holds](0409-a-turns-identity-is-the-kernels.md) | 2026-12-07 | [plugin-platform](../areas/plugin-platform.md), [channels](../areas/channels.md) |
| 0411 | [Plugins run in the kernel process until the Hub opens to third-party publishers](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md) | 2026-12-07 | [plugin-platform](../areas/plugin-platform.md), [auth](../areas/auth.md) |
| 0415 | [A plugin tool reads the bound uploads of its turn through a kernel service; the bytes never reach a model](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md) | 2026-12-08 | [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md), [channels](../areas/channels.md) |
| 0418 | [Remote MCP servers come from a curated Hub catalog; a plugin is granted named tools of a server closed to agents](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md) | 2026-12-08 | [plugin-platform](../areas/plugin-platform.md), [conductor](../areas/conductor.md), [mcp](../areas/mcp.md), [web-ui](../areas/web-ui.md) |
| 0424 | [Plugins declare access scopes, administrators bind them to people and groups, the kernel checks them](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) | 2026-12-08 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md), [auth](../areas/auth.md) |
| 0425 | [Plugin data outlives the uninstall; deleting it is a separate, previewed and audited administrator action](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md) | 2026-12-08 | [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md) |
| 0426 | [The user purge reaches plugin data: plugins declare their tables and person keys, the kernel stores the declaration and executes it](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md) | 2026-12-08 | [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md) |
| 0428 | [Automatic memory is a per-agent switch, read live before every write, fail closed](0428-automatic-memory-is-a-per-agent-switch-read-live-before-every-write.md) | 2026-12-08 | [privacy](../areas/privacy.md), [memory](../areas/memory.md) |
| 0437 | [`main` lands without "up to date" via REST squash merge; the merge queue is off](0437-main-lands-without-up-to-date-via-rest-squash-merge.md) | 2026-12-08 | [ci-process](../areas/ci-process.md) |
| 0451 | [Docs state what holds: ADRs record decisions, area specs hold the rules](0451-adrs-record-decisions-area-specs-hold-the-rules.md) | 2026-12-09 | [product-docs](../areas/product-docs.md), [ci-process](../areas/ci-process.md) |
| 0453 | [Releases are cut by hand by a code owner; a merge to `main` releases nothing](0453-releases-are-cut-by-hand-by-a-code-owner.md) | 2026-12-09 | [deployment](../areas/deployment.md) |
| 0454 | [`main` is the only long-lived branch; a pull request lands with one code owner's approval, enforced on the server](0454-main-is-the-only-long-lived-branch-and-lands-with-a-code-owners-approval.md) | 2026-12-09 | [ci-process](../areas/ci-process.md), [product-docs](../areas/product-docs.md) |
| 0455 | ["Konsultation" is agent asks agent, "Rückfrage" is agent asks person](0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md) | 2026-12-11 | [product-docs](../areas/product-docs.md) |
| 0456 | ["Moderator" and "moderation" replace "facilitator" and "facilitation" in product texts](0456-moderator-replaces-facilitator-in-product-texts.md) | 2026-12-11 | [product-docs](../areas/product-docs.md) |
| 0457 | ["Blueprint" replaces "archetype" as the product term](0457-blueprint-replaces-archetype-as-the-product-term.md) | 2026-12-11 | [product-docs](../areas/product-docs.md) |
| 0458 | [The plugin kind `extension` is gone; a package that still declares it is refused by name](0458-the-plugin-kind-extension-is-gone.md) | 2026-12-11 | [plugin-platform](../areas/plugin-platform.md) |
| 0459 | [The plugin kind `system-module` is `system-function`; a package that still declares the old kind is refused by name](0459-the-plugin-kind-system-module-is-system-function.md) | 2026-12-11 | [plugin-platform](../areas/plugin-platform.md) |
| 0460 | [A skill an agent works by is a working mode in code, schema and API](0460-a-skill-an-agent-works-by-is-a-working-mode-in-code-and-schema.md) | 2026-12-11 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md) |
| 0461 | [How an agent speaks is its personality in code, schema and API; a plugin has no identity](0461-how-an-agent-speaks-is-its-personality-in-code-and-schema.md) | 2026-12-11 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md) |
| 0462 | [The code says helper; a plugin no longer asks an agent, and the plugin API is 2.0.0](0462-the-code-says-helper.md) | 2026-12-11 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md) |
| 0463 | [A named set of people is a group in code, its people are members; `group:` replaces `role:`](0463-a-named-set-of-people-is-a-group-in-code.md) | 2026-12-11 | [auth](../areas/auth.md), [conductor](../areas/conductor.md) |
| 0464 | [The glossary keeps industry English and one word per thing; code names follow in their own pull requests](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md) | 2026-12-11 | [product-docs](../areas/product-docs.md) |
| 0465 | ["System function" replaces "system module" as the product term](0465-system-function-replaces-system-module-as-the-product-term.md) | 2026-12-11 | [product-docs](../areas/product-docs.md) |
| 0466 | [An agent's fixed form is its blueprint in code, schema and manifest](0466-an-agents-fixed-form-is-its-blueprint-in-code-schema-and-manifest.md) | 2026-12-11 | [agent-model](../areas/agent-model.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0467 | [The code says moderator and moderation; the moderator plugin keeps its id](0467-the-code-says-moderator-and-moderation.md) | 2026-12-11 | [facilitators](../areas/facilitators.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0468 | [The Privacy Shield has one name in code, its plugin a new id, and the mode is `shielded`](0468-the-privacy-shield-has-one-name-in-code-and-its-plugin-a-new-id.md) | 2026-12-11 | [privacy](../areas/privacy.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0469 | [The check of an answer is the fact check in code, schema and stream; its plugin has a new id](0469-the-check-of-an-answer-is-the-fact-check-in-code-and-its-plugin-a-new-id.md) | 2026-12-11 | [turn-pipeline](../areas/turn-pipeline.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0470 | [An agent's account on a channel is its bot in code; a person's channel account keeps its name](0470-an-agents-account-on-a-channel-is-its-bot-in-code.md) | 2026-12-11 | [channels](../areas/channels.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0471 | [An agent's question to a person is a clarifying question in code; the tool keeps its name](0471-an-agents-question-to-a-person-is-a-clarifying-question-in-code.md) | 2026-12-11 | [turn-pipeline](../areas/turn-pipeline.md), [product-docs](../areas/product-docs.md) |
| 0472 | [How an MCP server is signed in to is its sign-in mode in code and schema](0472-how-an-mcp-server-is-signed-in-to-is-its-sign-in-mode.md) | 2026-12-11 | [mcp](../areas/mcp.md), [product-docs](../areas/product-docs.md) |
| 0473 | [An administrator's yes to a risk is an acknowledgement in code and schema](0473-an-administrators-yes-to-a-risk-is-an-acknowledgement-in-code.md) | 2026-12-11 | [mcp](../areas/mcp.md), [product-docs](../areas/product-docs.md) |
| 0474 | [What the store is fed from is a plugin source or an MCP source in code; the Hub's wire format stays](0474-what-the-store-is-fed-from-is-a-source-in-code.md) | 2026-12-11 | [plugin-platform](../areas/plugin-platform.md), [mcp](../areas/mcp.md), [product-docs](../areas/product-docs.md) |
| 0475 | [The fast lane is spelled fast lane in code; its plugin keeps its id and a switched-off fast lane stays off](0475-the-fast-lane-is-spelled-fast-lane-in-code-its-plugin-keeps-its-id.md) | 2026-12-11 | [turn-pipeline](../areas/turn-pipeline.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0476 | [The person who runs an instance is the admin in code; the session routes are under `/api/v1/admin`](0476-the-person-who-runs-an-instance-is-the-admin-in-code.md) | 2026-12-11 | [auth](../areas/auth.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0477 | [Where people and agents talk is a chat in code, schema and API; the memory key keeps its literal](0477-where-people-and-agents-talk-is-a-chat-in-code-and-schema.md) | 2026-12-11 | [channels](../areas/channels.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0478 | [The code that runs an agent's turns is the agent runtime, the layer below it the management layer; the plugin ids stay](0478-the-code-that-runs-an-agents-turns-is-the-agent-runtime.md) | 2026-12-11 | [turn-pipeline](../areas/turn-pipeline.md), [memory](../areas/memory.md), [plugin-platform](../areas/plugin-platform.md), [product-docs](../areas/product-docs.md) |
| 0479 | [The kernel's source lives in the folder `kernel/`; the names a running instance and CI hold stay](0479-the-kernel-source-lives-in-the-folder-kernel-deployment-names-stay.md) | 2026-12-11 | [deployment](../areas/deployment.md), [ci-process](../areas/ci-process.md) |
| 0480 | [The images and the toolchain track the newest release of one Node major](0480-the-images-and-toolchain-track-the-newest-release-of-one-node-major.md) | 2026-12-14 | [deployment](../areas/deployment.md) |
| 0481 | [idaria ships as a server only; the desktop app is discontinued](0481-idaria-ships-as-a-server-only.md) | 2026-12-11 | [deployment](../areas/deployment.md) |
| 0482 | [A business step commits its rows and its audit row together, or none of them](0482-a-business-step-commits-its-rows-and-its-audit-row-together.md) | 2026-12-14 | [auth](../areas/auth.md), [conductor](../areas/conductor.md), [mcp](../areas/mcp.md), [plugin-platform](../areas/plugin-platform.md), [memory](../areas/memory.md) |
| 0483 | [A session ends when its sign-in method is disabled](0483-a-session-ends-when-its-sign-in-method-is-disabled.md) | 2026-12-15 | [auth](../areas/auth.md) |
| 0484 | [A person can stop a web chat turn on the server, and the stopped turn keeps its partial answer](0484-a-person-can-stop-a-web-chat-turn-and-it-keeps-its-partial-answer.md) | 2026-12-17 | [turn-pipeline](../areas/turn-pipeline.md), [channels](../areas/channels.md), [web-ui](../areas/web-ui.md) |
| 0485 | [A helper's prose answer reaches the agent's model masked, not as a digest](0485-a-helpers-prose-answer-is-read-masked.md) | 2026-12-17 | [agent-model](../areas/agent-model.md), [privacy](../areas/privacy.md) |
| 0486 | [Native OpenAI speaks the Responses API; OpenAI-compatible providers stay on Chat Completions](0486-native-openai-speaks-the-responses-api.md) | 2026-12-17 | [models](../areas/models.md) |
| 0487 | [The citation rule rides on the knowledge-graph result that carries the ids](0487-the-citation-rule-rides-on-the-graph-result-that-carries-the-ids.md) | 2026-12-17 | [turn-pipeline](../areas/turn-pipeline.md) |
| 0488 | [A replayed answer of another agent is not the agent's own turn](0488-a-replayed-answer-of-another-agent-is-not-the-agents-own-turn.md) | 2026-12-17 | [channels](../areas/channels.md), [agent-model](../areas/agent-model.md) |
| 0489 | [A failed turn keeps its plan's readers on the plan](0489-a-failed-turn-keeps-its-plans-readers-on-the-plan.md) | 2026-12-17 | [turn-pipeline](../areas/turn-pipeline.md), [privacy](../areas/privacy.md) |
| 0490 | [A lead carries the answer of a team member without an identity of its own](0490-a-lead-carries-the-answer-of-a-team-member-without-an-identity-of-its-own.md) | 2026-12-18 | [agent-model](../areas/agent-model.md) |
| 0491 | [A team assignment stores the consultation settings it implies](0491-a-team-assignment-stores-the-consultation-settings-it-implies.md) | 2026-12-18 | [agent-model](../areas/agent-model.md) |
| 0492 | [A replayed server-rendered answer reaches the model as its model view](0492-a-replayed-rendered-answer-reaches-the-model-as-its-model-view.md) | 2026-12-18 | [privacy](../areas/privacy.md), [channels](../areas/channels.md) |
| 0493 | [A web chat id is used once: its first turn stores the chat, a deleted id stays deleted](0493-a-web-chat-id-is-used-once.md) | 2026-12-18 | [auth](../areas/auth.md), [channels](../areas/channels.md) |
| 0494 | [A result that bypasses the Privacy Shield is personal by the tool's declaration, not by the bypass](0494-a-bypassed-result-is-personal-by-declaration.md) | 2026-12-18 | [privacy](../areas/privacy.md) |
