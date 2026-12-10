# Architecture Decision Records

This directory records the significant architecture decisions behind **idaria**,
an agentic operating system for building and running teams of AI agents across
channels, integrations, and a shared knowledge graph.

We use the [MADR](https://adr.github.io/madr/) format. Each record captures a
single decision: the problem, the options we weighed, what we chose, and the
consequences we accepted. ADRs are immutable once **Accepted** — to change a
decision, write a new ADR and mark the old one **Superseded by …**.
Marking means one note on the old record's status line (`Accepted — superseded in part by
…` or `refined by …`) and in the index; its body stays as written. A stale fact that
changes no decision (a moved path, a test file name, a default a later migration changed)
is corrected with a dated line under a closing `## Errata` heading, never in the text
above it.

## Why we keep ADRs

- Make the *reasoning* behind the architecture durable, not just the code.
- Give new contributors the "why", not only the "what".
- Avoid re-litigating settled trade-offs.

## Writing a new ADR

1. Copy [`0000-template.md`](0000-template.md) to the next free number:
   `NNNN-short-kebab-title.md`.
2. Fill in Context, Decision Drivers, Considered Options, Decision Outcome,
   and Consequences.
3. Open it as **Proposed**; flip to **Accepted** once agreed.
4. Add a row to the index below and name the record in every area of the topic map it
   binds.

## Topic map

Every area of the codebase and the records that bind it. Start here before a change
(`AGENTS.md`, section "ADR-Abgleich"): find the area, read its records. A record that
binds several areas is listed in each. `middleware/test/adrIndexGuard.test.ts` fails when a
record is missing from this map or from the index.

| Area | Where it lives | Records |
| ---- | -------------- | ------- |
| Product, licence, documentation | `LICENSE`, `README.md`, `docs/` | [0002](0002-mit-license-for-oss-core.md), [0011](REDIRECTS.md#0011), [0362](0362-product-name-is-idaria.md), [0451](0451-adrs-record-decisions-area-specs-hold-the-rules.md) |
| Agent model: virtual employees, envelope, consultation, discretion, triggers | `middleware/packages/harness-orchestrator/src/{routing,management,registry,consultation,discretion}/`, `middleware/src/{agents,triggers,execution}/`, `specs/2042-*` | [0012](0012-agents-are-virtual-employees.md), [0013](0013-speaker-stamping-and-identity-guard.md), [0015](0015-agent-archetypes-and-archetype-plugins.md), [0016](0016-least-privilege-and-the-agent-envelope.md), [0018](0018-consultation-instead-of-delegation.md), [0019](0019-discretion-as-information-flow-control.md), [0020](0020-proactive-agents-with-bounded-triggers.md), [0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md), [0032](REDIRECTS.md#0032), [0036](0036-agent-names-are-not-personal-data.md), [0163](REDIRECTS.md#0163), [0166](REDIRECTS.md#0166), [0217](REDIRECTS.md#0217), [0218](REDIRECTS.md#0218), [0240](REDIRECTS.md#0240), [0241](REDIRECTS.md#0241), [0242](REDIRECTS.md#0242), [0243](REDIRECTS.md#0243), [0244](REDIRECTS.md#0244), [0276](REDIRECTS.md#0276), [0277](REDIRECTS.md#0277), [0278](REDIRECTS.md#0278), [0279](REDIRECTS.md#0279), [0288](REDIRECTS.md#0288), [0290](REDIRECTS.md#0290), [0355](REDIRECTS.md#0355), [0394](REDIRECTS.md#0394), [0297](REDIRECTS.md#0297), [0298](REDIRECTS.md#0298), [0299](REDIRECTS.md#0299), [0321](REDIRECTS.md#0321), [0322](REDIRECTS.md#0322), [0323](REDIRECTS.md#0323), [0324](REDIRECTS.md#0324), [0316](REDIRECTS.md#0316), [0366](REDIRECTS.md#0366), [0376](REDIRECTS.md#0376), [0377](REDIRECTS.md#0377), [0379](REDIRECTS.md#0379), [0382](REDIRECTS.md#0382), [0383](REDIRECTS.md#0383), [0384](0384-an-agent-may-lead-a-team-of-agents.md), [0385](REDIRECTS.md#0385), [0386](REDIRECTS.md#0386), [0387](REDIRECTS.md#0387), [0389](0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md), [0388](REDIRECTS.md#0388), [0390](REDIRECTS.md#0390), [0391](REDIRECTS.md#0391), [0400](REDIRECTS.md#0400), [0401](REDIRECTS.md#0401), [0410](REDIRECTS.md#0410), [0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md), [0413](REDIRECTS.md#0413), [0421](REDIRECTS.md#0421), [0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md), [0431](REDIRECTS.md#0431), [0432](REDIRECTS.md#0432), [0433](REDIRECTS.md#0433), [0429](REDIRECTS.md#0429), [0438](REDIRECTS.md#0438) |
| Facilitators | `middleware/src/services/facilitatorContract.ts`, `middleware/src/execution/`, `specs/2043-*`, plugin repo `idaria-agent-facilitator` | [0022](0022-native-facilitators-as-an-archetype-plugin.md), [0023](REDIRECTS.md#0023), [0024](REDIRECTS.md#0024), [0025](REDIRECTS.md#0025), [0026](REDIRECTS.md#0026), [0027](REDIRECTS.md#0027), [0028](REDIRECTS.md#0028), [0029](REDIRECTS.md#0029), [0030](REDIRECTS.md#0030), [0031](REDIRECTS.md#0031), [0287](REDIRECTS.md#0287) |
| Plugin platform: packages, manifest, plugin-api, services, install, activation, routes, database, setup | `middleware/src/plugins/`, `middleware/src/platform/`, `middleware/packages/plugin-api/` | [0001](0001-plugin-distribution-via-signed-zip.md), [0003](0003-capability-based-multi-provider-middleware.md), [0014](0014-plugins-are-only-the-delivery-form.md), [0015](0015-agent-archetypes-and-archetype-plugins.md), [0017](0017-model-gateway-and-execution-contexts.md), [0044](0044-plugins-read-the-graph-through-bounded-services.md), [0046](REDIRECTS.md#0046), [0047](REDIRECTS.md#0047), [0048](REDIRECTS.md#0048), [0049](0049-plugin-api-semver-snapshot-and-compat-core.md), [0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md), [0051](REDIRECTS.md#0051), [0365](REDIRECTS.md#0365), [0052](0052-plugin-routes-auth-modes-and-public-path-grants.md), [0053](REDIRECTS.md#0053), [0054](REDIRECTS.md#0054), [0164](REDIRECTS.md#0164), [0166](REDIRECTS.md#0166), [0167](REDIRECTS.md#0167), [0169](REDIRECTS.md#0169), [0192](REDIRECTS.md#0192), [0193](REDIRECTS.md#0193), [0255](REDIRECTS.md#0255), [0256](REDIRECTS.md#0256), [0257](REDIRECTS.md#0257), [0285](REDIRECTS.md#0285), [0288](REDIRECTS.md#0288), [0289](REDIRECTS.md#0289), [0298](REDIRECTS.md#0298), [0299](REDIRECTS.md#0299), [0322](REDIRECTS.md#0322), [0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md), [0395](REDIRECTS.md#0395), [0405](REDIRECTS.md#0405), [0407](REDIRECTS.md#0407), [0408](REDIRECTS.md#0408), [0409](0409-a-turns-identity-is-the-kernels.md), [0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md), [0413](REDIRECTS.md#0413), [0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md), [0416](REDIRECTS.md#0416), [0420](REDIRECTS.md#0420), [0417](REDIRECTS.md#0417), [0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md), [0419](REDIRECTS.md#0419), [0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md), [0423](REDIRECTS.md#0423), [0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md), [0427](REDIRECTS.md#0427), [0433](REDIRECTS.md#0433), [0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md), [0440](REDIRECTS.md#0440), [0441](REDIRECTS.md#0441), [0442](REDIRECTS.md#0442), [0447](REDIRECTS.md#0447), [0444](REDIRECTS.md#0444), [0445](REDIRECTS.md#0445), [0446](REDIRECTS.md#0446), [0448](REDIRECTS.md#0448), [0449](REDIRECTS.md#0449), [0450](REDIRECTS.md#0450), [0452](REDIRECTS.md#0452) |
| Builder, sandbox, published apps, self-extension, skills, dev platform, plugin UI | `middleware/src/plugins/builder/`, `middleware/assets/boilerplate/`, `middleware/packages/harness-{sandbox,publish}/`, `middleware/src/plugins/selfExtension/`, `middleware/src/services/skill*.ts`, `middleware/src/issues/` | [0055](0055-agent-computer-is-a-docker-sandbox-per-scope.md), [0056](REDIRECTS.md#0056), [0057](REDIRECTS.md#0057), [0058](REDIRECTS.md#0058), [0059](REDIRECTS.md#0059), [0060](REDIRECTS.md#0060), [0061](REDIRECTS.md#0061), [0062](REDIRECTS.md#0062), [0063](REDIRECTS.md#0063), [0064](REDIRECTS.md#0064), [0065](0065-plugin-self-extension-is-operator-gated-and-non-escalating.md), [0066](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md), [0367](REDIRECTS.md#0367), [0067](REDIRECTS.md#0067), [0068](REDIRECTS.md#0068), [0069](REDIRECTS.md#0069), [0165](REDIRECTS.md#0165), [0196](REDIRECTS.md#0196), [0230](REDIRECTS.md#0230), [0232](REDIRECTS.md#0232), [0235](REDIRECTS.md#0235), [0236](REDIRECTS.md#0236), [0237](REDIRECTS.md#0237), [0239](REDIRECTS.md#0239), [0245](REDIRECTS.md#0245), [0260](REDIRECTS.md#0260), [0361](REDIRECTS.md#0361), [0407](REDIRECTS.md#0407) |
| Turn pipeline: tool loop, stream events, verifier, fast lane, plans, tasks, evals | `middleware/packages/harness-orchestrator/`, `harness-orchestrator-extras/`, `harness-verifier/`, `harness-plugin-{fast-path,plan-runner,quality-guard,discussion}/`, `middleware/test/{golden,adversarial}/` | [0005](0005-two-phase-confirmation-for-writes.md), [0006](REDIRECTS.md#0006), [0013](0013-speaker-stamping-and-identity-guard.md), [0018](0018-consultation-instead-of-delegation.md), [0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md), [0032](REDIRECTS.md#0032), [0037](REDIRECTS.md#0037), [0040](0040-one-graph-read-boundary-per-turn.md), [0070](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md), [0071](REDIRECTS.md#0071), [0072](0072-chat-stream-events-done-is-authoritative.md), [0073](REDIRECTS.md#0073), [0074](REDIRECTS.md#0074), [0075](REDIRECTS.md#0075), [0076](REDIRECTS.md#0076), [0077](REDIRECTS.md#0077), [0078](REDIRECTS.md#0078), [0079](REDIRECTS.md#0079), [0133](REDIRECTS.md#0133), [0163](REDIRECTS.md#0163), [0177](REDIRECTS.md#0177), [0190](0190-memorable-knowledge-promotion-and-merge-lifecycle.md), [0220](REDIRECTS.md#0220), [0221](REDIRECTS.md#0221), [0242](REDIRECTS.md#0242), [0265](REDIRECTS.md#0265), [0320](REDIRECTS.md#0320), [0332](REDIRECTS.md#0332), [0340](REDIRECTS.md#0340), [0350](REDIRECTS.md#0350), [0366](REDIRECTS.md#0366), [0368](REDIRECTS.md#0368), [0371](REDIRECTS.md#0371), [0376](REDIRECTS.md#0376), [0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md), [0404](REDIRECTS.md#0404), [0413](REDIRECTS.md#0413), [0414](REDIRECTS.md#0414), [0421](REDIRECTS.md#0421), [0423](REDIRECTS.md#0423), [0427](REDIRECTS.md#0427), [0429](REDIRECTS.md#0429), [0433](REDIRECTS.md#0433), [0439](REDIRECTS.md#0439), [0442](REDIRECTS.md#0442), [0447](REDIRECTS.md#0447) |
| Models: providers, adapters, model gateway, subscription logins, usage, embeddings, transcription | `middleware/packages/llm-*`, `harness-usage-telemetry/`, `harness-embeddings/`, `embedding-adapter-*`, `transcription-adapter-openai/`, `docs/model-gateway-call-sites.md` | [0003](0003-capability-based-multi-provider-middleware.md), [0017](0017-model-gateway-and-execution-contexts.md), [0031](REDIRECTS.md#0031), [0077](REDIRECTS.md#0077), [0080](REDIRECTS.md#0080), [0081](REDIRECTS.md#0081), [0082](REDIRECTS.md#0082), [0083](0083-neutral-llm-contract-and-wire-format-adapters.md), [0084](REDIRECTS.md#0084), [0085](REDIRECTS.md#0085), [0086](REDIRECTS.md#0086), [0087](REDIRECTS.md#0087), [0088](REDIRECTS.md#0088), [0121](REDIRECTS.md#0121), [0165](REDIRECTS.md#0165), [0194](REDIRECTS.md#0194), [0195](REDIRECTS.md#0195), [0196](REDIRECTS.md#0196), [0200](REDIRECTS.md#0200), [0215](REDIRECTS.md#0215), [0217](REDIRECTS.md#0217), [0243](REDIRECTS.md#0243), [0268](REDIRECTS.md#0268), [0275](REDIRECTS.md#0275), [0287](REDIRECTS.md#0287), [0399](REDIRECTS.md#0399), [0450](REDIRECTS.md#0450) |
| Privacy Shield, receipts, AI disclosure | `middleware/packages/harness-plugin-privacy-guard/`, `middleware/src/privacy/`, `middleware/src/receipts/`, `middleware/sidecars/pii-detector/`, `docs/trust-and-privacy.md`, `docs/ai-act-transparency.md` | [0019](0019-discretion-as-information-flow-control.md), [0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md), [0036](0036-agent-names-are-not-personal-data.md), [0078](REDIRECTS.md#0078), [0089](0089-ai-disclosure-in-the-outgoing-contract.md), [0090](REDIRECTS.md#0090), [0091](REDIRECTS.md#0091), [0092](0092-privacy-postures-bypass-and-org-clamp.md), [0093](REDIRECTS.md#0093), [0094](0094-privacy-shield-data-plane-boundary.md), [0095](REDIRECTS.md#0095), [0096](REDIRECTS.md#0096), [0097](REDIRECTS.md#0097), [0098](REDIRECTS.md#0098), [0099](REDIRECTS.md#0099), [0142](REDIRECTS.md#0142), [0165](REDIRECTS.md#0165), [0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md), [0191](REDIRECTS.md#0191), [0195](REDIRECTS.md#0195), [0196](REDIRECTS.md#0196), [0197](REDIRECTS.md#0197), [0198](REDIRECTS.md#0198), [0207](REDIRECTS.md#0207), [0241](REDIRECTS.md#0241), [0267](REDIRECTS.md#0267), [0268](REDIRECTS.md#0268), [0271](REDIRECTS.md#0271), [0272](REDIRECTS.md#0272), [0285](REDIRECTS.md#0285), [0296](REDIRECTS.md#0296), [0297](REDIRECTS.md#0297), [0350](REDIRECTS.md#0350), [0298](REDIRECTS.md#0298), [0299](REDIRECTS.md#0299), [0310](REDIRECTS.md#0310), [0315](REDIRECTS.md#0315), [0316](REDIRECTS.md#0316), [0320](REDIRECTS.md#0320), [0331](REDIRECTS.md#0331), [0332](REDIRECTS.md#0332), [0333](REDIRECTS.md#0333), [0429](REDIRECTS.md#0429), [0430](REDIRECTS.md#0430), [0431](REDIRECTS.md#0431), [0432](REDIRECTS.md#0432), [0433](REDIRECTS.md#0433), [0428](0428-automatic-memory-is-a-per-agent-switch-read-live-before-every-write.md), [0436](REDIRECTS.md#0436), [0440](REDIRECTS.md#0440) |
| Authentication, sessions, secrets, API conventions, outbound rules, audit | `middleware/src/{auth,credentials,secrets,http}/`, `middleware/packages/harness-api-key-auth/`, `docs/security-architecture.md` | [0005](0005-two-phase-confirmation-for-writes.md), [0007](0007-mcp-client-id-metadata-documents.md), [0016](0016-least-privilege-and-the-agent-envelope.md), [0032](REDIRECTS.md#0032), [0038](REDIRECTS.md#0038), [0052](0052-plugin-routes-auth-modes-and-public-path-grants.md), [0062](REDIRECTS.md#0062), [0100](REDIRECTS.md#0100), [0101](0101-api-keys-as-second-authentication-method.md), [0102](0102-credential-broker-stamps-secrets-and-owner-only-asks.md), [0103](REDIRECTS.md#0103), [0104](REDIRECTS.md#0104), [0105](REDIRECTS.md#0105), [0106](0106-operator-sessions-stateless-jwt-with-server-side-revocation.md), [0107](0107-org-security-postures-tighten-only-inbound-screening.md), [0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md), [0109](REDIRECTS.md#0109), [0110](REDIRECTS.md#0110), [0111](REDIRECTS.md#0111), [0112](0112-secret-vault-and-credential-keychain-two-master-keys.md), [0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md), [0114](REDIRECTS.md#0114), [0162](REDIRECTS.md#0162), [0164](REDIRECTS.md#0164), [0168](REDIRECTS.md#0168), [0175](REDIRECTS.md#0175), [0180](REDIRECTS.md#0180), [0184](REDIRECTS.md#0184), [0208](REDIRECTS.md#0208), [0215](REDIRECTS.md#0215), [0216](REDIRECTS.md#0216), [0225](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md), [0246](REDIRECTS.md#0246), [0277](REDIRECTS.md#0277), [0280](REDIRECTS.md#0280), [0290](REDIRECTS.md#0290), [0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md), [0301](REDIRECTS.md#0301), [0302](REDIRECTS.md#0302), [0330](REDIRECTS.md#0330), [0355](REDIRECTS.md#0355), [0394](REDIRECTS.md#0394), [0360](REDIRECTS.md#0360), [0395](REDIRECTS.md#0395), [0396](REDIRECTS.md#0396), [0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md), [0421](REDIRECTS.md#0421), [0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md), [0429](REDIRECTS.md#0429), [0439](REDIRECTS.md#0439), [0440](REDIRECTS.md#0440), [0449](REDIRECTS.md#0449), [0452](REDIRECTS.md#0452) |
| Memory, knowledge graph, persistence, migrations, object storage | `middleware/packages/harness-knowledge-graph-*`, `harness-memory*`, `middleware/migrations/`, `middleware/src/profile{Storage,Snapshots}/` | [0004](0004-knowledge-graph-as-memory-substrate.md), [0033](REDIRECTS.md#0033), [0034](0034-no-session-state-behind-a-transaction-pooler.md), [0035](REDIRECTS.md#0035), [0039](REDIRECTS.md#0039), [0040](0040-one-graph-read-boundary-per-turn.md), [0044](0044-plugins-read-the-graph-through-bounded-services.md), [0045](REDIRECTS.md#0045), [0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md), [0080](REDIRECTS.md#0080), [0097](REDIRECTS.md#0097), [0115](0115-binary-objects-in-an-optional-s3-compatible-store.md), [0116](0116-context-memory-modes-and-tiers.md), [0117](REDIRECTS.md#0117), [0118](REDIRECTS.md#0118), [0119](0119-independent-migration-series-per-subsystem.md), [0120](REDIRECTS.md#0120), [0121](REDIRECTS.md#0121), [0122](REDIRECTS.md#0122), [0123](REDIRECTS.md#0123), [0124](REDIRECTS.md#0124), [0162](REDIRECTS.md#0162), [0166](REDIRECTS.md#0166), [0167](REDIRECTS.md#0167), [0169](REDIRECTS.md#0169), [0180](REDIRECTS.md#0180), [0181](REDIRECTS.md#0181), [0182](REDIRECTS.md#0182), [0183](REDIRECTS.md#0183), [0184](REDIRECTS.md#0184), [0185](REDIRECTS.md#0185), [0186](REDIRECTS.md#0186), [0187](REDIRECTS.md#0187), [0190](0190-memorable-knowledge-promotion-and-merge-lifecycle.md), [0191](REDIRECTS.md#0191), [0192](REDIRECTS.md#0192), [0193](REDIRECTS.md#0193), [0194](REDIRECTS.md#0194), [0218](REDIRECTS.md#0218), [0255](REDIRECTS.md#0255), [0256](REDIRECTS.md#0256), [0257](REDIRECTS.md#0257), [0261](REDIRECTS.md#0261), [0262](REDIRECTS.md#0262), [0263](REDIRECTS.md#0263), [0264](REDIRECTS.md#0264), [0267](REDIRECTS.md#0267), [0295](REDIRECTS.md#0295), [0296](REDIRECTS.md#0296), [0315](REDIRECTS.md#0315), [0322](REDIRECTS.md#0322), [0323](REDIRECTS.md#0323), [0330](REDIRECTS.md#0330), [0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md), [0421](REDIRECTS.md#0421), [0425](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md), [0426](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md), [0428](0428-automatic-memory-is-a-per-agent-switch-read-live-before-every-write.md), [0429](REDIRECTS.md#0429), [0436](REDIRECTS.md#0436), [0441](REDIRECTS.md#0441)
| Conductor: workflows, runs, human steps, events, webhooks, discussions | `middleware/src/conductor/`, `middleware/packages/conductor-core/`, `specs/005-idaria-conductor/` | [0028](REDIRECTS.md#0028), [0038](REDIRECTS.md#0038), [0041](REDIRECTS.md#0041), [0042](REDIRECTS.md#0042), [0043](REDIRECTS.md#0043), [0125](REDIRECTS.md#0125), [0126](REDIRECTS.md#0126), [0127](REDIRECTS.md#0127), [0128](REDIRECTS.md#0128), [0129](REDIRECTS.md#0129), [0130](REDIRECTS.md#0130), [0131](0131-conductor-pure-engine-decides-the-kernel-performs.md), [0132](REDIRECTS.md#0132), [0133](REDIRECTS.md#0133), [0240](REDIRECTS.md#0240), [0250](REDIRECTS.md#0250), [0251](REDIRECTS.md#0251), [0252](REDIRECTS.md#0252), [0253](REDIRECTS.md#0253), [0416](REDIRECTS.md#0416), [0417](REDIRECTS.md#0417), [0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md), [0419](REDIRECTS.md#0419), [0420](REDIRECTS.md#0420), [0422](REDIRECTS.md#0422), [0423](REDIRECTS.md#0423), [0434](REDIRECTS.md#0434), [0435](REDIRECTS.md#0435), [0438](REDIRECTS.md#0438), [0443](REDIRECTS.md#0443), [0442](REDIRECTS.md#0442), [0446](REDIRECTS.md#0446)
| Channels and the send contract | `middleware/src/channels/`, `middleware/packages/harness-channel-{sdk,api}/`, `middleware/src/routes/chat*.ts` | [0006](REDIRECTS.md#0006), [0013](0013-speaker-stamping-and-identity-guard.md), [0027](REDIRECTS.md#0027), [0028](REDIRECTS.md#0028), [0037](REDIRECTS.md#0037), [0072](0072-chat-stream-events-done-is-authoritative.md), [0089](0089-ai-disclosure-in-the-outgoing-contract.md), [0101](0101-api-keys-as-second-authentication-method.md), [0134](0134-agents-own-bots-on-channels.md), [0135](0135-channel-plugin-contract-and-channel-type-ownership.md), [0136](REDIRECTS.md#0136), [0141](REDIRECTS.md#0141), [0144](REDIRECTS.md#0144), [0145](REDIRECTS.md#0145), [0146](REDIRECTS.md#0146), [0162](REDIRECTS.md#0162), [0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md), [0182](REDIRECTS.md#0182), [0222](REDIRECTS.md#0222), [0225](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md), [0244](REDIRECTS.md#0244), [0276](REDIRECTS.md#0276), [0278](REDIRECTS.md#0278), [0279](REDIRECTS.md#0279), [0280](REDIRECTS.md#0280), [0287](REDIRECTS.md#0287), [0289](REDIRECTS.md#0289), [0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md), [0301](REDIRECTS.md#0301), [0302](REDIRECTS.md#0302), [0310](REDIRECTS.md#0310), [0321](REDIRECTS.md#0321), [0333](REDIRECTS.md#0333), [0378](REDIRECTS.md#0378), [0379](REDIRECTS.md#0379), [0382](REDIRECTS.md#0382), [0383](REDIRECTS.md#0383), [0386](REDIRECTS.md#0386), [0391](REDIRECTS.md#0391), [0392](REDIRECTS.md#0392), [0397](REDIRECTS.md#0397), [0403](REDIRECTS.md#0403), [0404](REDIRECTS.md#0404), [0406](REDIRECTS.md#0406), [0408](REDIRECTS.md#0408), [0409](0409-a-turns-identity-is-the-kernels.md), [0414](REDIRECTS.md#0414), [0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md), [0420](REDIRECTS.md#0420), [0433](REDIRECTS.md#0433), [0446](REDIRECTS.md#0446), [0448](REDIRECTS.md#0448), [0452](REDIRECTS.md#0452) |
| MCP: client and public endpoint | `middleware/src/mcp/`, `middleware/packages/harness-orchestrator/src/mcp/`, `middleware/src/services/mcp*.ts` | [0007](0007-mcp-client-id-metadata-documents.md), [0008](REDIRECTS.md#0008), [0009](REDIRECTS.md#0009), [0108](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md), [0138](REDIRECTS.md#0138), [0139](REDIRECTS.md#0139), [0142](REDIRECTS.md#0142), [0143](0143-public-mcp-endpoint-is-stateless-and-default-deny.md), [0168](REDIRECTS.md#0168), [0205](REDIRECTS.md#0205), [0206](REDIRECTS.md#0206), [0207](REDIRECTS.md#0207), [0208](REDIRECTS.md#0208), [0210](REDIRECTS.md#0210), [0211](0211-stdio-mcp-servers-share-the-middleware-trust-domain.md), [0212](REDIRECTS.md#0212), [0213](REDIRECTS.md#0213), [0246](REDIRECTS.md#0246), [0270](REDIRECTS.md#0270), [0271](REDIRECTS.md#0271), [0272](REDIRECTS.md#0272), [0273](REDIRECTS.md#0273), [0288](REDIRECTS.md#0288), [0301](REDIRECTS.md#0301), [0317](REDIRECTS.md#0317), [0402](REDIRECTS.md#0402), [0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md), [0447](REDIRECTS.md#0447) |
| Built-in tool plugins: diagrams, office, web search | `middleware/packages/harness-{diagrams,plugin-office,plugin-web-search}/` | [0115](0115-binary-objects-in-an-optional-s3-compatible-store.md), [0137](REDIRECTS.md#0137), [0140](REDIRECTS.md#0140), [0147](REDIRECTS.md#0147), [0176](REDIRECTS.md#0176), [0177](REDIRECTS.md#0177), [0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md), [0266](REDIRECTS.md#0266) |
| Web UI (operator UI) | repo `byte5ai/idaria-admin` (pinned in `admin-ui.json`, checked out by `scripts/admin-ui-checkout.mjs`), `middleware/assets/plugin-ui/`, `docs/design.md` | [0006](REDIRECTS.md#0006), [0010](REDIRECTS.md#0010), [0066](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md), [0155](REDIRECTS.md#0155), [0159](REDIRECTS.md#0159), [0160](REDIRECTS.md#0160), [0161](REDIRECTS.md#0161), [0216](REDIRECTS.md#0216), [0217](REDIRECTS.md#0217), [0238](REDIRECTS.md#0238), [0277](REDIRECTS.md#0277), [0310](REDIRECTS.md#0310), [0333](REDIRECTS.md#0333), [0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md), [0367](REDIRECTS.md#0367), [0377](REDIRECTS.md#0377), [0384](0384-an-agent-may-lead-a-team-of-agents.md), [0397](REDIRECTS.md#0397), [0398](REDIRECTS.md#0398), [0412](REDIRECTS.md#0412), [0417](REDIRECTS.md#0417), [0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md) |
| Desktop app | `desktop/` | [0152](REDIRECTS.md#0152), [0153](0153-desktop-secret-custody-and-shell-trust-boundaries.md), [0154](0154-desktop-shell-supervises-the-unmodified-stack-with-bundled-postgres.md), [0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md) |
| Deployment, self-update, versioning, releases | `Dockerfile`, `docker-compose*.yaml`, `render.yaml`, `fly/`, `middleware/sidecars/updater/`, `middleware/src/update/`, `.github/workflows/{auto-release,release,publish-images}.yml` | [0148](REDIRECTS.md#0148), [0150](0150-compose-minimal-core-with-opt-in-overlays-and-prebuilt-images.md), [0152](REDIRECTS.md#0152), [0156](0156-operator-triggered-self-update-through-an-isolated-updater.md), [0158](0158-tag-only-automated-releases-with-two-phase-publish.md), [0270](REDIRECTS.md#0270), [0286](REDIRECTS.md#0286), [0363](0363-byte5s-own-instance-runs-released-images-on-azure.md), [0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md), [0370](REDIRECTS.md#0370), [0372](REDIRECTS.md#0372), [0373](REDIRECTS.md#0373), [0374](REDIRECTS.md#0374), [0405](REDIRECTS.md#0405) |
| CI, tests, dependencies, engineering process | `.github/`, `.hooks/`, `.specify/`, `specs/`, `middleware/scripts/check-*.mjs` | [0029](REDIRECTS.md#0029), [0035](REDIRECTS.md#0035), [0071](REDIRECTS.md#0071), [0149](REDIRECTS.md#0149), [0151](REDIRECTS.md#0151), [0157](0157-spec-driven-workflow-and-worktree-discipline.md), [0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md), [0369](REDIRECTS.md#0369), [0374](REDIRECTS.md#0374), [0375](REDIRECTS.md#0375), [0380](REDIRECTS.md#0380), [0381](REDIRECTS.md#0381), [0437](0437-main-lands-without-up-to-date-via-rest-squash-merge.md), [0405](REDIRECTS.md#0405), [0451](0451-adrs-record-decisions-area-specs-hold-the-rules.md) |

Records 0046 to 0164 come from the coverage audit of 2026-11-25: the complete source was
read against the records, and every decision found in the code without a record got one.
They are retroactive, so each states the costs and open residuals visible in the code at
that date.

## Index

| #    | Title                                                              | Status   | Date       |
| ---- | ------------------------------------------------------------------ | -------- | ---------- |
| 0001 | [Plugin distribution via signed ZIP packages](0001-plugin-distribution-via-signed-zip.md) — "signed" means SHA-256-pinned; no publisher signature exists (see its implementation note) | Accepted | 2026-06-03 |
| 0002 | [MIT license for the open-source core](0002-mit-license-for-oss-core.md) | Accepted | 2026-06-03 |
| 0003 | [Capability-based, multi-provider middleware](0003-capability-based-multi-provider-middleware.md) | Accepted; Superseded in part by 0053 | 2026-06-03 |
| 0004 | [Knowledge graph as the agent memory substrate](0004-knowledge-graph-as-memory-substrate.md) | Accepted | 2026-06-03 |
| 0005 | [Two-phase confirmation for write-capable connectors](0005-two-phase-confirmation-for-writes.md) | Accepted; Superseded in part by 0415 | 2026-06-03 |
| 0006 | [In-context surfacing for background chat streams (no toasts)](REDIRECTS.md#0006) | Accepted | 2026-07-02 |
| 0007 | [Client ID Metadata Documents coexist permanently with manual OAuth clients](0007-mcp-client-id-metadata-documents.md) | Accepted | 2026-07-30 |
| 0008 | [MCP connection lifetime and pooling](REDIRECTS.md#0008) | Accepted; Superseded in part by 0205 | 2026-08-06 |
| 0009 | [Default TTL for MCP tool-list caching](REDIRECTS.md#0009) | Accepted | 2026-08-15 |
| 0010 | [Adopting the Lume icon + state-as-glyph specs into core](REDIRECTS.md#0010) | Accepted | 2026-08-17 |
| 0011 | [The root README is a landing page; detail lives in `docs/`](REDIRECTS.md#0011) | Accepted | 2026-10-09 |
| 0012 | [Agents are virtual employees; no orchestrator agent](0012-agents-are-virtual-employees.md) | Accepted; Superseded in part by 0386, 0387, 0389 | 2026-11-19 |
| 0013 | [Speaker stamping, one typed emitter and a fail-closed identity guard](0013-speaker-stamping-and-identity-guard.md) | Accepted; Amended by 0391 | 2026-11-19 |
| 0014 | [Plugins are only the delivery form; one manifest kind per plugin](0014-plugins-are-only-the-delivery-form.md) | Accepted | 2026-11-19 |
| 0015 | [Agent archetypes, delivered by archetype plugins](0015-agent-archetypes-and-archetype-plugins.md) | Accepted; Superseded in part by 0166 | 2026-11-19 |
| 0016 | [Least privilege by default; everything inside one agent's envelope](0016-least-privilege-and-the-agent-envelope.md) | Accepted; Superseded in part by 0366 | 2026-11-19 |
| 0017 | [Model gateway, execution contexts and the plugin sandbox](0017-model-gateway-and-execution-contexts.md) | Accepted; Superseded in part by 0165 | 2026-11-19 |
| 0018 | [Consultation instead of delegation between agents](0018-consultation-instead-of-delegation.md) | Accepted; Superseded in part by 0379, 0387 | 2026-11-19 |
| 0019 | [Discretion as information flow control](0019-discretion-as-information-flow-control.md) | Accepted; Amended by 0387, 0431 | 2026-11-19 |
| 0020 | [Proactive agents through bounded triggers, no heartbeats](0020-proactive-agents-with-bounded-triggers.md) | Accepted | 2026-11-19 |
| 0021 | [Deterministic first, side channels for data, natural chat answers](0021-deterministic-first-side-channels-and-uncluttered-answers.md) | Accepted | 2026-11-19 |
| 0022 | [Native facilitators: an archetype delivered by an archetype plugin](0022-native-facilitators-as-an-archetype-plugin.md) | Accepted | 2026-11-19 |
| 0023 | [Facilitators: moderation working modes, per-facilitator defaults, readiness per channel](REDIRECTS.md#0023) | Accepted | 2026-11-20 |
| 0024 | [Facilitation closing procedure, result status and retention](REDIRECTS.md#0024) | Accepted | 2026-11-20 |
| 0025 | [Facilitation contributions and decisions: electorate, quiet recording, consent, repeats](REDIRECTS.md#0025) | Accepted | 2026-11-20 |
| 0026 | [Facilitation sessions: linked conversations, binding close and spoken contributions](REDIRECTS.md#0026) | Accepted | 2026-11-20 |
| 0027 | [Agent reactions for quiet recording](REDIRECTS.md#0027) | Accepted | 2026-11-20 |
| 0028 | [Channel-triggered workflows start only for the addressed agent](REDIRECTS.md#0028) | Accepted | 2026-11-21 |
| 0029 | [Facilitator acceptance matrix and CI](REDIRECTS.md#0029) | Accepted | 2026-11-21 |
| 0030 | [The kernel bounds closing scopes and the deadline wait](REDIRECTS.md#0030) | Accepted | 2026-11-21 |
| 0031 | [Audio meeting source split from the native facilitator epic](REDIRECTS.md#0031) | Accepted | 2026-11-22 |
| 0032 | [The caller of a tool call is named like the author of a message](REDIRECTS.md#0032) | Accepted | 2026-11-23 |
| 0033 | [The memory tool protects shared trees by path; rules come only from the seed](REDIRECTS.md#0033) | Accepted | 2026-11-23 |
| 0034 | [No session-scoped Postgres state on the shared pool; a notification is only a hint](0034-no-session-state-behind-a-transaction-pooler.md) | Accepted | 2026-11-20 |
| 0035 | [Postgres tests are found by their name; CI guards the name and holds a floor](REDIRECTS.md#0035) | Accepted | 2026-11-23 |
| 0036 | [Agent names are not personal data; a human's name vetoes the exemption](0036-agent-names-are-not-personal-data.md) | Accepted | 2026-11-24 |
| 0037 | [Question cards: typed questions out, typed answers in](REDIRECTS.md#0037) | Accepted | 2026-11-19 |
| 0038 | [Conductor operator routes: a malformed id is a 400, an unknown id a 404](REDIRECTS.md#0038) | Accepted | 2026-11-23 |
| 0039 | [Memory access is verified against a hand-written oracle and a canary sweep](REDIRECTS.md#0039) | Accepted | 2026-11-24 |
| 0040 | [Private knowledge stays private: one graph read boundary per turn for every read path](0040-one-graph-read-boundary-per-turn.md) | Accepted | 2026-11-24 |
| 0041 | [Conductor webhooks: context opt-in, bounded retention, signed timestamps, rotation grace](REDIRECTS.md#0041) | Accepted | 2026-11-24 |
| 0042 | [Conductor event ids belong to the sender; the catalog only suggests](REDIRECTS.md#0042) | Accepted | 2026-11-24 |
| 0043 | [Draft previews run agent steps as tool-less turns](REDIRECTS.md#0043) | Accepted | 2026-11-25 |
| 0044 | [Plugins read the graph only through bounded services](0044-plugins-read-the-graph-through-bounded-services.md) | Accepted; Superseded in part by [0256](REDIRECTS.md#0256); refined by [0255](REDIRECTS.md#0255), [0257](REDIRECTS.md#0257) | 2026-11-25 |
| 0045 | [A topic is content of every member: cluster per owner set, show only to full readers](REDIRECTS.md#0045) | Accepted | 2026-11-25 |
| 0046 | [Plugin activation fails soft: a circuit breaker, a typed failure code and one activation result](REDIRECTS.md#0046) | Accepted | 2026-11-25 |
| 0047 | [Built-in plugins: seeded at boot, version follows the image, an operator uninstall sticks](REDIRECTS.md#0047) | Accepted; Superseded in part by 0192 | 2026-11-25 |
| 0048 | [One ingest pipeline for every package door, and one error contract (409 / 413 / 422)](REDIRECTS.md#0048) | Accepted | 2026-11-25 |
| 0049 | [plugin-api is versioned by its type surface; a snapshot guards it and `compat.core` is enforced where a package comes in](0049-plugin-api-semver-snapshot-and-compat-core.md) | Accepted; Superseded in part by 0405 | 2026-11-25 |
| 0050 | [Plugin database access: declared, operator-granted, and migrated by the kernel's one runner](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md) | Accepted | 2026-11-25 |
| 0051 | [Plugin registries are admin-managed runtime config; a failing registry degrades the store and never blocks it](REDIRECTS.md#0051) | Accepted; amended by 0365 | 2026-11-25 |
| 0052 | [Plugin HTTP routes: session by default, no self-declared "no auth", public only by an operator-granted prefix](0052-plugin-routes-auth-modes-and-public-path-grants.md) | Accepted | 2026-11-25 |
| 0053 | [A plugin reaches a service only by manifest declaration; one active provider per capability](REDIRECTS.md#0053) | Accepted | 2026-11-25 |
| 0054 | [Setup fields: typed values, secrets in a per-plugin vault namespace, validation on the server](REDIRECTS.md#0054) | Accepted | 2026-11-25 |
| 0055 | [An agent's computer is a Docker container per scope, off by default, with wired limits and a command floor](0055-agent-computer-is-a-docker-sandbox-per-scope.md) | Accepted; Superseded in part by 0361 | 2026-11-25 |
| 0056 | [The Builder model works behind deterministic gates; loops are bounded and a turn outlives its connection](REDIRECTS.md#0056) | Accepted — smoke criterion superseded by [0232](REDIRECTS.md#0232) | 2026-11-25 |
| 0057 | [Builder builds run as a host child process over one shared build template, behind a coalescing queue](REDIRECTS.md#0057) | Accepted | 2026-11-25 |
| 0058 | [Builder drafts belong to one operator; a draft is installed through the same ingest as an uploaded ZIP](REDIRECTS.md#0058) | Accepted | 2026-11-25 |
| 0059 | [A Builder preview activates the draft in-process; its tools are captured, its rights are those of its manifest](REDIRECTS.md#0059) | Accepted | 2026-11-25 |
| 0060 | [The capability-plugin package contract lives in the boilerplate; two reference plugins keep it honest](REDIRECTS.md#0060) | Accepted | 2026-11-25 |
| 0061 | [Risk verdicts on skills and plugin packages are advisory; a failed scan never reads as clean](REDIRECTS.md#0061) | Accepted | 2026-11-25 |
| 0062 | [`/api/dev` is authenticated scaffolding; no operator surface depends on the dev flag](REDIRECTS.md#0062) | Accepted | 2026-11-25 |
| 0063 | [The Dev Platform is a plugin in its own repository; core keeps generic extension points and no reference to it](REDIRECTS.md#0063) | Accepted | 2026-11-25 |
| 0064 | [The Plugin Builder writes a spec and slots into boilerplate templates, never a free-form package](REDIRECTS.md#0064) | Accepted | 2026-11-25 |
| 0065 | [A plugin may propose to extend itself; the kernel refuses any widening, and an operator can only narrow](0065-plugin-self-extension-is-operator-gated-and-non-escalating.md) | Accepted | 2026-11-25 |
| 0066 | [A plugin UI is a static bundle in a same-origin frame, styled only through core's vocabulary](0066-plugin-ui-runs-in-a-same-origin-frame-with-a-fixed-style-vocabulary.md) | Accepted; refined by 0364 | 2026-11-25 |
| 0067 | [Published apps are immutable versions with a pointer, one data volume per app, and their own origin](REDIRECTS.md#0067) | Proposed | 2026-11-25 |
| 0068 | [A skill has a home scope, a four-state lifecycle and a signed manifest; sharing is a grant](REDIRECTS.md#0068) | Proposed | 2026-11-25 |
| 0069 | [Issues go upstream as the operator or as a scoped GitHub App, sanitized and confirmed by a human](REDIRECTS.md#0069) | Accepted | 2026-11-25 |
| 0070 | [The answer verifier binds verdicts to evidence; `enforce` is a delivery gate that fails closed](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md) | Accepted | 2026-11-25 |
| 0071 | [Model behaviour is gated by evals outside the unit suite: verdict classes and a two-tier adversarial suite](REDIRECTS.md#0071) | Accepted | 2026-11-25 |
| 0072 | [Chat stream events: `text_delta` is a preview, `done` is authoritative, new fields are additive](0072-chat-stream-events-done-is-authoritative.md) | Accepted | 2026-11-25 |
| 0073 | [Dispatch guards: no provider means off, a failing provider means refuse, a refusal is a tool result](REDIRECTS.md#0073) | Accepted | 2026-11-25 |
| 0074 | [The fast lane: one triage, one deterministic read query, any miss falls back to the agent](REDIRECTS.md#0074) | Accepted — amended by [0221](REDIRECTS.md#0221), superseded there by [0265](REDIRECTS.md#0265), superseded in part by [0414](REDIRECTS.md#0414) | 2026-11-25 |
| 0075 | [One user request runs each tool call once and records the answer the user got](REDIRECTS.md#0075) | Accepted | 2026-11-25 |
| 0076 | [Plan as data: turn hooks observe and never gate; a step counts as done only with evidence](REDIRECTS.md#0076) | Accepted | 2026-11-25 |
| 0077 | [The prompt is laid out for the cache prefix; tools are advertised per turn, by name order, once per name](REDIRECTS.md#0077) | Accepted | 2026-11-25 |
| 0078 | [Tool errors reach the model by provenance: thrown text is withheld, returned text redacted, refusals are typed](REDIRECTS.md#0078) | Accepted | 2026-11-25 |
| 0079 | [The tool loop is bounded by a loop guard, a finalize pass and a timeout hierarchy checked at boot](REDIRECTS.md#0079) | Accepted | 2026-11-25 |
| 0080 | [One active embedding provider; it declares its vector space, and a switch discards the stored vectors only on explicit confirmation](REDIRECTS.md#0080) | Accepted | 2026-11-25 |
| 0081 | [One fallback hop before any output, for availability failures only; a per-provider breaker skips a failing provider](REDIRECTS.md#0081) | Accepted | 2026-11-25 |
| 0082 | [Models are named by class, role or qualified id; the catalog is discovered live from family rules](REDIRECTS.md#0082) | Accepted | 2026-11-25 |
| 0083 | [One neutral LLM contract; vendor SDKs live only in wire-format adapters](0083-neutral-llm-contract-and-wire-format-adapters.md) | Accepted | 2026-11-25 |
| 0084 | [Provider credentials are namespaced per provider; the data-protection posture is declared by the provider and defaults to the cautious reading](REDIRECTS.md#0084) | Accepted | 2026-11-25 |
| 0085 | [Callers send neutral hints; the adapter knows the model, and what a model does not take is left out, not raised](REDIRECTS.md#0085) | Accepted | 2026-11-25 |
| 0086 | [A subscription login is a provider: host capability instead of a vault secret, two shapes, one spawn gate, billed at zero](REDIRECTS.md#0086) | Accepted | 2026-11-25 |
| 0087 | [Speech-to-text is one neutral capability with one active provider; installing it is the consent, and a spend brake is on from the first day](REDIRECTS.md#0087) | Accepted | 2026-11-25 |
| 0088 | [The usage ledger is append-only and in USD; prices are a code table, and a missing price is resolved when the ledger is read](REDIRECTS.md#0088) | Accepted | 2026-11-25 |
| 0089 | [AI disclosure is computed behind the model, in the outgoing contract, and only an operator can switch it off](0089-ai-disclosure-in-the-outgoing-contract.md) | Accepted | 2026-11-25 |
| 0090 | [Names are detected by an optional, pinned sidecar; prompt masking is gated per locale](REDIRECTS.md#0090) | Accepted | 2026-11-25 |
| 0091 | [Fields are cleared only by a scoped operator entry; idaria suggests, an admin or a narrow auto-approval decides](REDIRECTS.md#0091) | Accepted | 2026-11-25 |
| 0092 | [Privacy posture: `guarded` by default, bypass by the tool's owner, one org clamp that fails closed](0092-privacy-postures-bypass-and-org-clamp.md) | Accepted | 2026-11-25 |
| 0093 | [The privacy receipt: PII-free, one per request, written only when the shield acted, best-effort](REDIRECTS.md#0093) | Accepted | 2026-11-25 |
| 0094 | [Privacy Shield: tool results stay behind a data-plane boundary, the model works on a digest](0094-privacy-shield-data-plane-boundary.md) | Accepted | 2026-11-25 |
| 0095 | [Free text is masked by wire substitution with server-side restore, and fails closed](REDIRECTS.md#0095) | Accepted | 2026-11-25 |
| 0096 | [Receipts are hash-chained and checkpoint-signed: detection, not prevention, verifiable offline](REDIRECTS.md#0096) | Accepted | 2026-11-25 |
| 0097 | [Content stored without a shield is stamped `unprotected` and kept out of shielded turns](REDIRECTS.md#0097) | Accepted | 2026-11-25 |
| 0098 | [Uploaded PII cells are encrypted at rest and readable only behind the shield; link keys are a deliberate identity handle](REDIRECTS.md#0098) | Accepted | 2026-11-25 |
| 0099 | [The answer verifier's model requests run under the turn's privacy view, handed over before finalize](REDIRECTS.md#0099) | Accepted | 2026-11-25 |
| 0100 | [The admin audit trail: append-only, one actor rule, written by the kernel](REDIRECTS.md#0100) | Accepted | 2026-11-25 |
| 0101 | [API keys are a second authentication method: one shared implementation, a service identity per key, exact scopes](0101-api-keys-as-second-authentication-method.md) | Accepted | 2026-11-25 |
| 0102 | [Credential keychain: the broker stamps the secret onto the request; only the owner approves an ask](0102-credential-broker-stamps-secrets-and-owner-only-asks.md) | Accepted; Superseded in part by 0394 | 2026-11-25 |
| 0103 | [First-user setup: an operator token in front, exactly one admin behind a table lock](REDIRECTS.md#0103) | Accepted | 2026-11-25 |
| 0104 | [Every unanswered request ends in a JSON `{ code, message }`; a terminal callback replaces Express's final handler](REDIRECTS.md#0104) | Accepted | 2026-11-25 |
| 0105 | [One session gate in front of `/api`; the list of public paths is closed and core-owned](REDIRECTS.md#0105) | Accepted; Superseded in part by [0452](REDIRECTS.md#0452) | 2026-11-25 |
| 0106 | [Operator sessions: a stateless signed cookie, one evaluation function, revocation by a per-user version](0106-operator-sessions-stateless-jwt-with-server-side-revocation.md) | Accepted | 2026-11-25 |
| 0107 | [Org security postures: three levels, tighten-only, inbound screening outside the model, fail-open with evidence](0107-org-security-postures-tighten-only-inbound-screening.md) | Accepted | 2026-11-25 |
| 0108 | [Outbound requests: the rule follows who chose the URL; untrusted targets are checked at connect time](0108-outbound-url-rules-follow-the-trust-class-of-the-source.md) | Accepted | 2026-11-25 |
| 0109 | [Password sign-in limiting: per (account, client) pairs, a device cookie, no account lock](REDIRECTS.md#0109) | Accepted | 2026-11-25 |
| 0110 | [`Principal` is a typed `user` or `role`, canonicalised per kind; it says who, never what they may do](REDIRECTS.md#0110) | Accepted | 2026-11-25 |
| 0111 | [The request trust boundary: forwarded headers count only from named hops; the scheme can be declared](REDIRECTS.md#0111) | Accepted | 2026-11-25 |
| 0112 | [Secrets at rest: a namespaced encrypted vault and a separate keychain key; production refuses dev keys](0112-secret-vault-and-credential-keychain-two-master-keys.md) | Accepted | 2026-11-25 |
| 0113 | [Sign-in providers behind one contract; every operator account is an administrator](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md) | Accepted; Superseded in part by 0396 | 2026-11-25 |
| 0114 | [`auth: 'teams-sso'`: the kernel verifies Teams tab tokens for plugin routes](REDIRECTS.md#0114) | Accepted | 2026-11-25 |
| 0115 | [Binary objects live in one optional S3-compatible store; metadata stays in Postgres](0115-binary-objects-in-an-optional-s3-compatible-store.md) | Accepted | 2026-11-25 |
| 0116 | [Context memory: one memory stack per chat context, four per-agent modes, fail-closed](0116-context-memory-modes-and-tiers.md) | Accepted; Superseded in part by [0261](REDIRECTS.md#0261) — refined by [0182](REDIRECTS.md#0182) | 2026-11-25 |
| 0117 | [Turn memory ages: decay score, HOT/WARM/COLD tiers and per-scope quotas](REDIRECTS.md#0117) | Accepted | 2026-11-25 |
| 0118 | [One generic node and edge table for the graph; bulk and structured data go to sidecar tables](REDIRECTS.md#0118) | Accepted; Superseded in part by 0295 | 2026-11-25 |
| 0119 | [Schema changes are forward-only SQL files in independent series, applied at boot](0119-independent-migration-series-per-subsystem.md) | Accepted | 2026-11-25 |
| 0120 | [The memory purge deletes what its preview showed, and writes its audit row first](REDIRECTS.md#0120) | Accepted | 2026-11-25 |
| 0121 | [One embedding model per vector space: a gate at activation, destructive steps only on operator action](REDIRECTS.md#0121) | Accepted | 2026-11-25 |
| 0122 | [Profile state and its snapshots are bytes in Postgres; snapshots are immutable and content-addressed](REDIRECTS.md#0122) | Accepted | 2026-11-25 |
| 0123 | [Scratch memory is a virtual `/memories` file tree behind one store port](REDIRECTS.md#0123) | Accepted | 2026-11-25 |
| 0124 | [Storage capabilities ship as two sibling providers; bootstrap installs exactly one](REDIRECTS.md#0124) | Accepted | 2026-11-25 |
| 0125 | [Conductor action steps: one flat id catalog, run in the operator's trust class](REDIRECTS.md#0125) | Accepted; Superseded in part by 0419 | 2026-11-25 |
| 0126 | [Agent discussions are relayed by the kernel: the transcript is the bus, the chat a projection](REDIRECTS.md#0126) | Accepted | 2026-11-25 |
| 0127 | [Work started by a message to a bot runs as that bot's agent, or not at all](REDIRECTS.md#0127) | Accepted | 2026-11-25 |
| 0128 | [Conductor runs: a checkpoint per step, a fenced lease, reconcile as the resume path](REDIRECTS.md#0128) | Accepted | 2026-11-25 |
| 0129 | [Agent-started workflows come only from curated patterns, with a TTL and quotas](REDIRECTS.md#0129) | Accepted | 2026-11-25 |
| 0130 | [Conductor human steps: durable awaits, late-bound roles, an explicit path for a rejection](REDIRECTS.md#0130) | Accepted | 2026-11-25 |
| 0131 | [Conductor: a pure engine decides the path, the kernel performs the steps](0131-conductor-pure-engine-decides-the-kernel-performs.md) | Accepted | 2026-11-25 |
| 0132 | [Workflow templates are data: slot placeholders in ref fields, three disjoint grammars](REDIRECTS.md#0132) | Accepted | 2026-11-25 |
| 0133 | [Long-running tools return a handle: one task-store seam, leased, resumed where safe, failed where not](REDIRECTS.md#0133) | Accepted | 2026-11-25 |
| 0134 | [One bot per agent per channel; its key routes exclusively and its credentials stay in the channel plugin](0134-agents-own-bots-on-channels.md) | Accepted | 2026-11-25 |
| 0135 | [Channels are plugins behind one kernel contract; a channel type belongs to the plugin that claimed it first](0135-channel-plugin-contract-and-channel-type-ownership.md) | Accepted; Superseded in part by [0452](REDIRECTS.md#0452) | 2026-11-25 |
| 0136 | [One WebSocket upgrade listener; authentication before the handshake; a channel socket lives no longer than its session](REDIRECTS.md#0136) | Accepted | 2026-11-25 |
| 0137 | [Generated diagrams and office files live in object storage, content-addressed, and are served through HMAC-signed expiring URLs](REDIRECTS.md#0137) | Accepted — signed payload refined by [0176](REDIRECTS.md#0176) | 2026-11-25 |
| 0138 | [MCP `input_required`: nothing is parked across a wait; the call ends and is replayed, bounded to one round](REDIRECTS.md#0138) | Accepted | 2026-11-25 |
| 0139 | [Operator-configured MCP targets: private hosts allowed, link-local and metadata refused, stdio switchable](REDIRECTS.md#0139) | Accepted; Superseded in part by 0211 | 2026-11-25 |
| 0140 | [A formula in a generated workbook may only compute over cells of that workbook](REDIRECTS.md#0140) | Accepted | 2026-11-25 |
| 0141 | [The public chat API is a channel plugin; callers are server-side API keys with exact scopes, kept as hashes in the vault](REDIRECTS.md#0141) | Accepted | 2026-11-25 |
| 0142 | [On the public MCP endpoint an unmasked tool result is refused, never served](REDIRECTS.md#0142) | Accepted; Superseded in part by 0212 | 2026-11-25 |
| 0143 | [The public MCP endpoint is stateless, dark by default, and a key reaches only the tools an operator named](0143-public-mcp-endpoint-is-stateless-and-default-deny.md) | Accepted | 2026-11-25 |
| 0144 | [Where a channel shows no cards, the kernel posts the question as text and keeps it open](REDIRECTS.md#0144) | Accepted | 2026-11-25 |
| 0145 | [The channel states where a turn came from; the kernel validates it and an unknown origin reaches no context memory](REDIRECTS.md#0145) | Accepted — refined by [0182](REDIRECTS.md#0182) | 2026-11-25 |
| 0146 | [The web chat is a kernel HTTP route: NDJSON stream, session pinned to one agent, identity from the session only](REDIRECTS.md#0146) | Accepted — refined by [0180](REDIRECTS.md#0180), [0182](REDIRECTS.md#0182) | 2026-11-25 |
| 0147 | [Web search is a plugin capability with one operator-chosen provider; upstream text never enters an error message](REDIRECTS.md#0147) | Accepted | 2026-11-25 |
| 0148 | [The build stamp `IDARIA_VERSION` is the running version; `/health` reports it without a session](REDIRECTS.md#0148) | Accepted; Superseded in part by 0363 | 2026-11-25 |
| 0149 | [A CI check that asserts nothing fails; debt is held by ratchets that only tighten; token-spending evals stay off pull requests](REDIRECTS.md#0149) | Accepted | 2026-11-25 |
| 0150 | [The self-hosted stack is a three-service core from prebuilt images; every optional feature is an overlay file](0150-compose-minimal-core-with-opt-in-overlays-and-prebuilt-images.md) | Accepted | 2026-11-25 |
| 0151 | [A high or critical npm advisory blocks the merge; an exception is dated, reasoned, route-checked and expires in 90 days](REDIRECTS.md#0151) | Accepted | 2026-11-25 |
| 0152 | [Desktop installers are built per architecture on each release, signed fail-soft but verified, and update from GitHub Releases behind a snapshot](REDIRECTS.md#0152) | Accepted | 2026-11-25 |
| 0153 | [The desktop shell holds the master keys, authenticates its own database and gates the renderer by origin and phase](0153-desktop-secret-custody-and-shell-trust-boundaries.md) | Accepted | 2026-11-25 |
| 0154 | [The desktop app is an Electron shell that supervises the unmodified kernel and web-ui on a bundled PostgreSQL](0154-desktop-shell-supervises-the-unmodified-stack-with-bundled-postgres.md) | Accepted; amended by 0364 | 2026-11-25 |
| 0155 | [Lume is the operator UI's design language; one token file carries the whole theme](REDIRECTS.md#0155) | Accepted; Superseded in part by 0364 | 2026-11-25 |
| 0156 | [Self-update is notify-only by default; applying one is an opt-in sidecar, gated on the new version's health](0156-operator-triggered-self-update-through-an-isolated-updater.md) | Accepted | 2026-11-25 |
| 0157 | [Non-trivial work starts from a spec in `specs/`; every commit comes from a worktree and reaches `main` through a squash-merged PR](0157-spec-driven-workflow-and-worktree-discipline.md) | Accepted | 2026-11-25 |
| 0158 | [Releases are cut automatically from Conventional Commits as tags; a release is published only once its macOS update feed exists](0158-tag-only-automated-releases-with-two-phase-publish.md) | Accepted; Superseded in part by 0405 | 2026-11-25 |
| 0159 | [Operator UI text lives in two version-controlled JSON catalogs, held by checks and a ratchet](REDIRECTS.md#0159) | Accepted; Superseded in part by 0364 | 2026-11-25 |
| 0160 | [Loading boundaries sit per segment, so a not-found page answers 404](REDIRECTS.md#0160) | Accepted; Superseded in part by 0364 | 2026-11-25 |
| 0161 | [The web-ui is the browser's only origin; it proxies the middleware at request time](REDIRECTS.md#0161) | Accepted; amended by 0364 | 2026-11-25 |
| 0162 | [The session scope has a typed form, `ScopeId`; the wire string does not move](REDIRECTS.md#0162) | Accepted — attachment bindings refined by [0178](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) | 2026-11-25 |
| 0163 | [Agent runtimes are built from a Postgres config snapshot and hot-reloaded by diff](REDIRECTS.md#0163) | Accepted | 2026-11-25 |
| 0164 | [Plugin OAuth runs in a kernel broker driven by a declarative provider descriptor](REDIRECTS.md#0164) | Accepted | 2026-11-25 |
| 0165 | [The model gateway is an admission check in every adapter; the CLI path is refused under a privacy guard](REDIRECTS.md#0165) | Accepted; Superseded in part by 0195, 0215 | 2026-11-25 |
| 0166 | [Own database roles for archetype plugins are opt-in; `graphPool` for archetypes is deprecated](REDIRECTS.md#0166) | Accepted | 2026-11-25 |
| 0167 | [A plugin's entity writes stay in its declared entity systems](REDIRECTS.md#0167) | Accepted — refined by [0169](REDIRECTS.md#0169) | 2026-11-25 |
| 0168 | [MCP OAuth token lifecycle: invalidation marks and revoke-on-disconnect](REDIRECTS.md#0168) | Accepted | 2026-11-26 |
| 0169 | [A plugin that declares no entity systems writes no entities or facts](REDIRECTS.md#0169) | Accepted | 2026-11-26 |
| 0175 | [An MCP OAuth flow completes only in the session of the user who started it; authorize URLs never reach model text](REDIRECTS.md#0175) | Accepted | 2026-11-26 |
| 0176 | [A signed download link is bound to the route that issued it](REDIRECTS.md#0176) | Accepted | 2026-11-26 |
| 0177 | [Files and diagrams a tool produces are delivered only with the turn that produced them](REDIRECTS.md#0177) | Accepted | 2026-11-26 |
| 0178 | [Stored attachments come only from channel adapters, as structured data, and are bound to their conversation at upload](0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) | Accepted — refined in part by [0310](REDIRECTS.md#0310) | 2026-11-26 |
| 0180 | [A web chat belongs to the account that created it; legacy chats go to the only account or to nobody](REDIRECTS.md#0180) | Accepted | 2026-11-26 |
| 0181 | [A new memory belongs to its saver; sharing goes only through add-owner, to real users](REDIRECTS.md#0181) | Accepted | 2026-11-26 |
| 0182 | [Web chat, web routines and Public API turns carry an origin built from the account or API key](REDIRECTS.md#0182) | Accepted | 2026-11-26 |
| 0183 | [Memorable knowledge is private unless shared on purpose](REDIRECTS.md#0183) | Accepted | 2026-11-26 |
| 0184 | [Owner-less legacy web chats are given to one account by an audited operator tool](REDIRECTS.md#0184) | Accepted | 2026-11-26 |
| 0185 | [Memory without an owner follows its source; an operator deletes it one by one](REDIRECTS.md#0185) | Accepted | 2026-11-26 |
| 0186 | [The user purge erases one person: resolved selector, shared memory de-owned, their data and identity deleted](REDIRECTS.md#0186) | Accepted | 2026-11-26 |
| 0187 | [Generated files are recorded with person and chat and deleted with them, refcounted](REDIRECTS.md#0187) | Accepted | 2026-11-26 |
| 0190 | [Memorable knowledge lifecycle: retired turns, one promotion path, safe auto-merge](0190-memorable-knowledge-promotion-and-merge-lifecycle.md) | Accepted | 2026-11-26 |
| 0191 | [Memory notes are restored on write and re-masked on read](REDIRECTS.md#0191) | Accepted | 2026-11-26 |
| 0192 | [The saved memory-backend choice wins over the environment on every boot](REDIRECTS.md#0192) | Accepted | 2026-11-26 |
| 0193 | [Environment variables seed boot-managed plugin config only when set; a stored operator value wins](REDIRECTS.md#0193) | Accepted | 2026-11-26 |
| 0194 | [Embedding and model consumers follow provider changes live](REDIRECTS.md#0194) | Accepted | 2026-11-26 |
| 0195 | [The subscription-CLI path runs under the Privacy Shield instead of being refused](REDIRECTS.md#0195) | Accepted | 2026-11-26 |
| 0196 | [CLI sub-agents of operator tools run outside the Privacy Shield; the conductor builder maps a privacy refusal to "unavailable"](REDIRECTS.md#0196) | Accepted | 2026-11-26 |
| 0197 | [Intern exemptions may be granted per tool operation](REDIRECTS.md#0197) | Accepted | 2026-11-26 |
| 0198 | [A transcript of the user's own upload is prompt-masked, not interned](REDIRECTS.md#0198) | Accepted | 2026-11-26 |
| 0200 | [Model adapters send only to declared hosts; a custom endpoint is an allow-list entry](REDIRECTS.md#0200) | Accepted | 2026-11-26 |
| 0205 | [MCP calls are re-sent only when safe, and a failed request ends only itself](REDIRECTS.md#0205) | Accepted | 2026-11-26 |
| 0206 | [Unattended MCP callers get typed outcomes and start no interaction](REDIRECTS.md#0206) | Accepted | 2026-11-26 |
| 0207 | [Binary MCP content never reaches a model as text, and one tool-result cap holds with or without the shield](REDIRECTS.md#0207) | Accepted | 2026-11-26 |
| 0208 | [Switching an MCP server to service delegation is confirmed and audited; reading OAuth status registers nothing](REDIRECTS.md#0208) | Accepted | 2026-11-26 |
| 0210 | [Static MCP headers and API keys are Vault-backed templates, never row values](REDIRECTS.md#0210) | Accepted | 2026-11-26 |
| 0211 | [stdio MCP servers share the middleware's trust domain; the Compose stack ships them off](0211-stdio-mcp-servers-share-the-middleware-trust-domain.md) | Accepted; Superseded in part by 0270 | 2026-11-26 |
| 0212 | [The public MCP endpoint answers a tool error as a tool error, without its text](REDIRECTS.md#0212) | Accepted | 2026-11-26 |
| 0213 | [Replacing a public MCP key binding needs explicit consent; dead keys are named](REDIRECTS.md#0213) | Accepted | 2026-11-26 |
| 0215 | [System modules use the kernel provider pool; provider API keys live in one vault scope](REDIRECTS.md#0215) | Accepted | 2026-11-26 |
| 0216 | [Operator config writes carry an expected revision; a stale write returns 409](REDIRECTS.md#0216) | Accepted | 2026-11-26 |
| 0217 | [Character sliders are target levels measured against a per-model-family baseline that the editor shows](REDIRECTS.md#0217) | Accepted | 2026-11-26 |
| 0218 | [Slug-keyed agent state moves under the tombstone on delete, so a reused slug starts empty](REDIRECTS.md#0218) | Accepted | 2026-11-26 |
| 0220 | [The answer language follows the user, with an operator fallback](REDIRECTS.md#0220) | Accepted; Superseded in part by 0320, 0332 | 2026-11-26 |
| 0221 | [A fast-lane miss hands its executed call to the agent](REDIRECTS.md#0221) | Superseded by 0265 | 2026-11-26 |
| 0222 | [Channels read outgoing attachment bytes in-process](REDIRECTS.md#0222) | Accepted | 2026-11-26 |
| 0225 | [A channel account is linked to an idaria user only through the kernel, on an operator-issued pairing](0225-channel-account-links-to-an-idaria-user-only-through-the-kernel.md) | Accepted | 2026-11-26 |
| 0230 | [Builder build status has one emitter, stable codes, and a missing test credential is not a failed build](REDIRECTS.md#0230) | Accepted | 2026-11-26 |
| 0232 | [The runtime smoke passes only when a handler ran, on its own stub instance, and never calls a tool declared as writing](REDIRECTS.md#0232) | Accepted | 2026-11-26 |
| 0235 | [Builder choices accept free answers and expire after five minutes](REDIRECTS.md#0235) | Accepted | 2026-11-26 |
| 0236 | [Declined preview turns are marked in the transcript](REDIRECTS.md#0236) | Accepted | 2026-11-26 |
| 0237 | [Builder publish reviews the generated manifest and reports activation](REDIRECTS.md#0237) | Accepted | 2026-11-26 |
| 0238 | [Agent Canvas deletes configuration with confirmation and grants individual MCP tools](REDIRECTS.md#0238) | Accepted | 2026-11-26 |
| 0239 | [Builder generates bilingual setup text while preserving draft values](REDIRECTS.md#0239) | Accepted | 2026-11-26 |
| 0240 | [Recurring schedules run in a named time zone](REDIRECTS.md#0240) | Accepted | 2026-11-26 |
| 0241 | [Field-level interning exemption for kernel tools that mix state and user text](REDIRECTS.md#0241) | Accepted; Superseded in part by 0297 | 2026-11-26 |
| 0242 | [Routine runs and trigger firings are unattended turns](REDIRECTS.md#0242) | Accepted; Superseded in part by 0340 | 2026-11-26 |
| 0243 | [Routine cost is shown per run and on the routine's trigger](REDIRECTS.md#0243) | Accepted | 2026-11-26 |
| 0244 | [Routine deliveries are context of the chat they land in](REDIRECTS.md#0244) | Accepted; Superseded in part by 0278, 0279 | 2026-11-26 |
| 0245 | [Coalesce consecutive manual Builder edits in draft history](REDIRECTS.md#0245) | Accepted | 2026-11-26 |
| 0246 | [Attribute an MCP OAuth connection to the signed-in initiator](REDIRECTS.md#0246) | Accepted | 2026-11-26 |
| 0250 | [Conductor schedules retain their own time zone](REDIRECTS.md#0250) | Accepted | 2026-11-26 |
| 0251 | [Conductor cron slots expire after their minute](REDIRECTS.md#0251) | Accepted | 2026-11-26 |
| 0252 | [Conductor templates map people at instantiation](REDIRECTS.md#0252) | Accepted | 2026-11-26 |
| 0253 | [Conductor template review requires a second available operator](REDIRECTS.md#0253) | Accepted | 2026-11-26 |
| 0255 | [A granted `graphPool` covers only the plugin's own tables](REDIRECTS.md#0255) | Accepted | 2026-11-26 |
| 0256 | [Through `memoryStore@1` a plugin changes only the top-level trees it declares and owns](REDIRECTS.md#0256) | Accepted | 2026-11-26 |
| 0257 | [Recall and curation services resolve only for the boundary implementers; `entityRefBus` is publish-only for plugins](REDIRECTS.md#0257) | Accepted | 2026-11-26 |
| 0260 | [`/api/dev` is loopback-only under `NODE_ENV=production`](REDIRECTS.md#0260) | Accepted | 2026-11-27 |
| 0261 | [Agents on memory mode `off` move to `members`; `off` is an explicit shared agent](REDIRECTS.md#0261) | Accepted | 2026-11-27 |
| 0262 | [A user purge covers every linked channel identity and ends the person's web sessions](REDIRECTS.md#0262) | Accepted | 2026-11-27 |
| 0263 | [Bulk promotion checks discretion from the stored turn labels; operators may un-retire a turn](REDIRECTS.md#0263) | Accepted | 2026-11-27 |
| 0264 | [An env seed may write a kernel fallback instead of removing the key](REDIRECTS.md#0264) | Accepted | 2026-11-27 |
| 0265 | [A fast-lane miss replays its executed call as the agent's first tool round](REDIRECTS.md#0265) | Accepted | 2026-11-27 |
| 0266 | [An expired file link is renewed through a kernel route for a signed-in caller, up to 30 days after it expired](REDIRECTS.md#0266) | Accepted | 2026-11-27 |
| 0267 | [`query_rows` range filters on date columns compare as dates; encrypted columns stay unfilterable](REDIRECTS.md#0267) | Accepted | 2026-11-27 |
| 0268 | [A CLI sub-agent in a guarded turn gets the v4 verb tools under the caller's handle](REDIRECTS.md#0268) | Accepted | 2026-11-27 |
| 0270 | [stdio MCP servers run as their own OS user, without the middleware's environment or data directory](REDIRECTS.md#0270) | Accepted | 2026-11-27 |
| 0271 | [The public MCP endpoint serves the file producers again, each result behind a detector check](REDIRECTS.md#0271) | Accepted | 2026-11-27 |
| 0272 | [An MCP image reaches the model as an image only where no shield masks the server and the wire carries it](REDIRECTS.md#0272) | Accepted | 2026-11-27 |
| 0273 | [A deleted API key takes its public MCP binding with it](REDIRECTS.md#0273) | Accepted | 2026-11-27 |
| 0275 | [Provider OAuth tokens live in the kernel scope only; older module copies are folded in newest-wins](REDIRECTS.md#0275) | Accepted | 2026-11-27 |
| 0276 | [A web chat's agent pin carries the agent id; a pin whose slug now names another agent is refused](REDIRECTS.md#0276) | Accepted | 2026-11-27 |
| 0277 | [The other agent config writes carry an expected revision, one counter per resource](REDIRECTS.md#0277) | Accepted | 2026-11-27 |
| 0278 | [Routine deliveries travel as conversation context: no fast-path loss, dropped when they cannot be masked](REDIRECTS.md#0278) | Accepted | 2026-11-27 |
| 0279 | [Channel chats see their routine deliveries through a kernel lookup by session scope](REDIRECTS.md#0279) | Accepted | 2026-11-27 |
| 0280 | [A channel-account link is an operator offer the channel redeems; the fact lives on the identity node](REDIRECTS.md#0280) | Accepted — refined by [0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md), [0302](REDIRECTS.md#0302) | 2026-11-27 |
| 0285 | [Proof inclusion (anp) ships as the omadia-proof plugin on top of the receipt chain](REDIRECTS.md#0285) | Accepted | 2026-11-27 |
| 0286 | [A versioned deployment directory with check and plan gates; agent-run apply comes later and only as a granted capability](REDIRECTS.md#0286) | Accepted | 2026-11-27 |
| 0287 | [The audio meeting source is part of the Teams channel plugin and joins as the agent's own tenant user](REDIRECTS.md#0287) | Accepted | 2026-11-27 |
| 0288 | [Satellites are outbound-only capability bridges; agents stay on the hub](REDIRECTS.md#0288) | Accepted | 2026-11-27 |
| 0289 | [The Linear channel is a third plugin, with one Linear app per agent](REDIRECTS.md#0289) | Accepted | 2026-11-27 |
| 0290 | [The credential broker reaches agents only as a granted capability in the caller's envelope](REDIRECTS.md#0290) | Accepted; Superseded in part by 0355 | 2026-11-27 |
| 0295 | [Process ids are opaque; old ids resolve through `legacy_id`](REDIRECTS.md#0295) | Accepted | 2026-11-27 |
| 0296 | [Stored text with an earlier turn's placeholder is withheld per entry](REDIRECTS.md#0296) | Accepted | 2026-11-27 |
| 0297 | [Agent triggers run in the person's zone and confirm themselves readably](REDIRECTS.md#0297) | Accepted | 2026-11-27 |
| 0298 | [A file tool that delivers only into the turn's answer declares no effect](REDIRECTS.md#0298) | Accepted | 2026-11-27 |
| 0299 | [An internal Kroki renderer is a reader inside the instance](REDIRECTS.md#0299) | Accepted | 2026-11-27 |
| 0300 | [Entra directory people anchor channel identities and per-person tokens; they are not accounts](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md) | Accepted | 2026-11-27 |
| 0301 | [A directory person connects a per-person MCP server bound to their Teams SSO token, never through a bearer link](REDIRECTS.md#0301) | Accepted | 2026-11-27 |
| 0302 | [A turn origin's channel type is checked against the calling plugin; a link to a disabled account is not applied](REDIRECTS.md#0302) | Accepted; Superseded in part by 0409 | 2026-11-27 |
| 0310 | [Web-chat uploads are stored and bound by a kernel route and stated to the turn by the kernel, never by the request](REDIRECTS.md#0310) | Accepted | 2026-11-27 |
| 0315 | [Under a shield, the own conversation's plans follow the plan rule, not the session tail](REDIRECTS.md#0315) | Accepted | 2026-11-27 |
| 0316 | [Streamed tool outputs wait for the answer's egress check](REDIRECTS.md#0316) | Accepted | 2026-11-27 |
| 0317 | [The stdio shim supervises the server under the run-as user](REDIRECTS.md#0317) | Accepted | 2026-11-27 |
| 0320 | [The AI-disclosure line follows the language of the answer it is appended to](REDIRECTS.md#0320) | Accepted; refined by 0331 | 2026-11-27 |
| 0321 | [Routine deliveries reach an open web chat as a signal on a per-chat event stream](REDIRECTS.md#0321) | Accepted | 2026-11-27 |
| 0322 | [Routine deliveries and transcript turns are appended, not written back whole](REDIRECTS.md#0322) | Accepted | 2026-11-27 |
| 0323 | [Deleting a web chat or a routine purges its conversation history in the graph](REDIRECTS.md#0323) | Accepted | 2026-11-27 |
| 0324 | [A manual routine run passes the budget checks of a scheduled firing first](REDIRECTS.md#0324) | Accepted | 2026-11-27 |
| 0330 | [A new web chat id must be lower case](REDIRECTS.md#0330) | Accepted | 2026-11-27 |
| 0331 | [An undecided answer takes the language of the user message for the disclosure line](REDIRECTS.md#0331) | Accepted | 2026-11-27 |
| 0332 | [Kernel notices in a turn follow the language of the user's message](REDIRECTS.md#0332) | Accepted | 2026-11-27 |
| 0333 | [Web chat uploads are checked by their content and capped per account](REDIRECTS.md#0333) | Accepted | 2026-11-27 |
| 0340 | [A turn is grounded in its frozen start time, not only its date](REDIRECTS.md#0340) | Accepted; Superseded in part by 0350 | 2026-11-27 |
| 0350 | [A chat turn reads its clock in the speaker's zone](REDIRECTS.md#0350) | Accepted | 2026-11-28 |
| 0355 | [The credential broker tools run as the turn's idaria account; the agent grant only narrows](REDIRECTS.md#0355) | Accepted; Superseded in part by 0394 | 2026-11-28 |
| 0360 | [Keychain admin surface: the owner revokes a personal credential, operators see metadata](REDIRECTS.md#0360) | Accepted | 2026-11-28 |
| 0361 | [The sandbox registry is wired; the idle sweep is an operator action](REDIRECTS.md#0361) | Accepted | 2026-11-28 |
| 0362 | [The product name is idaria: a hard cut with a one-time instance migration](0362-product-name-is-idaria.md) | Accepted | 2026-11-29 |
| 0363 | [byte5's own instance runs released images on Azure; the Fly instance and its deploy script are retired](0363-byte5s-own-instance-runs-released-images-on-azure.md) | Accepted | 2026-11-30 |
| 0364 | [The operator UI lives in its own repository; the core pins a commit and publishes the image under the unchanged name](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md) | Accepted | 2026-11-30 |
| 0365 | [The public registry default is registry.idaria.ai; hub.idaria.ai stays a working alias](REDIRECTS.md#0365) | Accepted | 2026-12-01 |
| 0366 | [The instance default agent holds only the base modules; every further capability is an explicit grant](REDIRECTS.md#0366) | Accepted | 2026-12-01 |
| 0367 | [The host themes plugin UIs; core keeps the vocabulary and the fallback](REDIRECTS.md#0367) | Accepted | 2026-12-01 |
| 0368 | [Running turns are a process-local list of metadata that operators read by polling](REDIRECTS.md#0368) | Accepted; Superseded in part by [0371](REDIRECTS.md#0371); refined by [0376](REDIRECTS.md#0376); Superseded in part by [0442](REDIRECTS.md#0442) | 2026-12-02 |
| 0369 | [A pull request that only moves the operator UI pin skips the core suites](REDIRECTS.md#0369) | Accepted; refined by 0380 | 2026-12-02 |
| 0370 | [Releases are tagged one at a time; their artifacts build in parallel and never move a pointer backwards](REDIRECTS.md#0370) | Accepted | 2026-12-02 |
| 0371 | [A non-streamed turn lists the tools its own loop runs](REDIRECTS.md#0371) | Accepted | 2026-12-03 |
| 0372 | [A release is published when its images are pushed; desktop installers are built on request and carry the latest flag](REDIRECTS.md#0372) | Accepted | 2026-12-03 |
| 0373 | [Images are built on a runner of their own architecture and joined by digest](REDIRECTS.md#0373) | Accepted | 2026-12-03 |
| 0374 | [Image dependency layers survive code changes; the build stamp is the last layer](REDIRECTS.md#0374) | Accepted | 2026-12-03 |
| 0375 | [The middleware suite runs as parallel jobs behind one required check](REDIRECTS.md#0375) | Accepted | 2026-12-03 |
| 0376 | [A running turn names its origin and the turn that asked](REDIRECTS.md#0376) | Accepted | 2026-12-03 |
| 0377 | [An agent may carry an area, for grouping the workforce only](REDIRECTS.md#0377) | Accepted | 2026-12-03 |
| 0378 | [The Teams target directory answers a stale list while it renews, and searches ids only for id-like text](REDIRECTS.md#0378) | Accepted | 2026-12-03 |
| 0379 | [A consulted agent answers as itself, or is not consulted](REDIRECTS.md#0379) | Accepted; Superseded in part by 0382, 0383; Amended by 0387, 0390 | 2026-12-03 |
| 0380 | [Changelog entries are fragments, folded into the changelog by hand](REDIRECTS.md#0380) | Proposed | 2026-12-03 |
| 0381 | [`main` lands through a merge queue](REDIRECTS.md#0381) | Superseded by 0437 | 2026-12-03 |
| 0382 | [`consult` offers only colleagues available to the asker](REDIRECTS.md#0382) | Proposed; Superseded in part by 0387 | 2026-12-04 |
| 0383 | [The identity judge reads long answers in overlapping windows](REDIRECTS.md#0383) | Proposed | 2026-12-04 |
| 0384 | [An agent may lead a team of agents, as a named relation without authority](0384-an-agent-may-lead-a-team-of-agents.md) | Accepted | 2026-12-04 |
| 0385 | [A workforce plan is data, compiled into calls of the operator routes](REDIRECTS.md#0385) | Accepted | 2026-12-04 |
| 0386 | [A lead's team comes along when its bot is added to a conversation](REDIRECTS.md#0386) | Accepted; Amended by 0389 | 2026-12-04 |
| 0387 | [A team assignment lets the lead ask its members, who answer with their own rights](REDIRECTS.md#0387) | Accepted; Amended by 0389, 0431 | 2026-12-04 |
| 0388 | [A broad-reach confirmation never covers a check the operator has not seen](REDIRECTS.md#0388) | Accepted | 2026-12-04 |
| 0389 | [Inviting an agent into a room lets the people in that room use it there](0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md) | Accepted | 2026-12-04 |
| 0390 | [A turn keeps what colleagues contributed to it, and the tail shows it as theirs](REDIRECTS.md#0390) | Accepted | 2026-12-04 |
| 0391 | [A draft the identity guard blocks gets one rewrite before the notice](REDIRECTS.md#0391) | Accepted | 2026-12-04 |
| 0392 | [A chat install runs as the signed-in administrator when the sign-in allows it](REDIRECTS.md#0392) | Accepted | 2026-12-05 |
| 0393 | [A plugin runs a tool through `ctx.tools.invoke` only inside a grant: the agent's, or a declared dependency](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) | Accepted | 2026-12-07 |
| 0394 | [A personal credential is used through the broker, under the grant its owner approved for one agent](REDIRECTS.md#0394) | Accepted | 2026-12-07 |
| 0395 | [`ctx.http` trusts an operator-set certificate per plugin host; the request budget is declared](REDIRECTS.md#0395) | Accepted | 2026-12-07 |
| 0396 | [The local password policy has two modes, and is strict outside development](REDIRECTS.md#0396) | Accepted | 2026-12-07 |
| 0397 | [The browser chat cache belongs to one installation and one account](REDIRECTS.md#0397) | Accepted | 2026-12-07 |
| 0398 | [The operator UI shows Microsoft features only where the kernel reports them](REDIRECTS.md#0398) | Accepted; refined by [0412](REDIRECTS.md#0412) | 2026-12-07 |
| 0399 | [A model request may carry the caller's abort signal, and an adapter cancels the vendor request with it](REDIRECTS.md#0399) | Accepted | 2026-12-07 |
| 0400 | [A workforce plan shows every identity change to an existing agent, confirms each one on the default agent, and bounds its cost](REDIRECTS.md#0400) | Accepted | 2026-12-07 |
| 0401 | [Broad-reach checks run serialised and bind what each system is reached for](REDIRECTS.md#0401) | Accepted | 2026-12-07 |
| 0402 | [stdio config env keys are validated, reserved names are refused](REDIRECTS.md#0402) | Accepted | 2026-12-07 |
| 0403 | [The delegated sign-out of `teamsProvisioner@1` forgets local tokens and says so; `recoverableByRefresh` is required](REDIRECTS.md#0403) | Accepted | 2026-12-07 |
| 0404 | [A non-streamed turn fails with a reference and reports committed tools](REDIRECTS.md#0404) | Accepted | 2026-12-07 |
| 0405 | [The plugin SDK packages are published to npm; plugins build against a pinned version and still run against the host's copy](REDIRECTS.md#0405) | Accepted | 2026-12-07 |
| 0406 | [A channel plugin reports a failure as a code and a fixed sentence](REDIRECTS.md#0406) | Accepted | 2026-12-07 |
| 0407 | [A plugin runs a kernel capability without an agent only on an operator grant](REDIRECTS.md#0407) | Accepted | 2026-12-07 |
| 0408 | [Plugin-facing kernel services are facades with exactly their SDK contract](REDIRECTS.md#0408) | Accepted | 2026-12-07 |
| 0409 | [A turn's identity is the kernel's: the agent turn carries it, and a plugin names the user only for a channel it holds](0409-a-turns-identity-is-the-kernels.md) | Accepted; Superseded in part by [0442](REDIRECTS.md#0442); Superseded in part by [0447](REDIRECTS.md#0447) | 2026-12-07 |
| 0410 | [A default-agent confirmation binds its entry; the broad-reach lock stays per process](REDIRECTS.md#0410) | Accepted | 2026-12-07 |
| 0411 | [Plugins run in the kernel process until the Hub opens to third-party publishers](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md) | Accepted | 2026-12-07 |
| 0412 | [The Microsoft operator UI stays in the core UI; an instance without Teams offers one "Connect Microsoft Teams" card](REDIRECTS.md#0412) | Accepted | 2026-12-07 |
| 0413 | [A system module brings no model-facing tools; a capability plugin ships them and is granted per agent](REDIRECTS.md#0413) | Accepted | 2026-12-08 |
| 0414 | [An LLM-free canvas answer is not a recorded turn; only the kernel records turns](REDIRECTS.md#0414) | Accepted | 2026-12-08 |
| 0415 | [A plugin tool reads the bound uploads of its turn through a kernel service; the bytes never reach a model](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md) | Accepted | 2026-12-08 |
| 0416 | [Plugins resolve directory people through a facade; workflow templates gain value slots](REDIRECTS.md#0416) | Accepted | 2026-12-08 |
| 0417 | [A workflow shows its steps by title and phase, and an action step returns typed results the run view reads](REDIRECTS.md#0417) | Accepted; Superseded in part by 0443 | 2026-12-08 |
| 0418 | [Remote MCP servers are offered from a curated catalog on the Hub, and a plugin is granted named tools of a server closed to agents](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md) | Accepted | 2026-12-08 |
| 0419 | [Action errors are typed, take the step's fallback, and open a workflow incident](REDIRECTS.md#0419) | Accepted | 2026-12-08 |
| 0420 | [An operator process lets an agent write to directory people only on an operator grant](REDIRECTS.md#0420) | Accepted | 2026-12-08 |
| 0421 | [CRM writes go through a preview draft bound to the asking person: create and internal notes only, no delete, off by default](REDIRECTS.md#0421) | Accepted | 2026-12-08 |
| 0422 | [A Conductor human step notifies its holders when it opens](REDIRECTS.md#0422) | Proposed | 2026-12-08 |
| 0423 | [A plugin capability can be `conductor_only`: the kernel runs it as a workflow action step and through nothing else](REDIRECTS.md#0423) | Accepted | 2026-12-08 |
| 0424 | [A plugin declares access scopes; the operator binds them to people and groups, and the kernel checks them at routes and tool calls](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) | Accepted | 2026-12-08 |
| 0425 | [Plugin data outlives the uninstall; deleting it is a separate, previewed and audited operator action](0425-plugin-data-outlives-the-uninstall-deleting-it-is-a-separate-audited-action.md) | Proposed; Superseded in part by 0441 | 2026-12-08 |
| 0426 | [The user purge reaches plugin data: plugins declare their tables and person keys, the kernel stores the declaration and executes it](0426-the-user-purge-reaches-plugin-data-through-declared-person-tables.md) | Accepted | 2026-12-08 |
| 0427 | [Plugins read the turn's id, unattended mark and tool call through the `turnContext@1` facade](REDIRECTS.md#0427) | Accepted; Superseded in part by [0442](REDIRECTS.md#0442) | 2026-12-08 |
| 0428 | [Automatic memory is a per-agent switch, read live before every write, fail closed](0428-automatic-memory-is-a-per-agent-switch-read-live-before-every-write.md) | Accepted | 2026-12-08 |
| 0429 | [A CRM write names the person or a neutral phrase, never a principal; note texts on leads and opportunities reach the model only on one scoped operator entry](REDIRECTS.md#0429) | Accepted | 2026-12-08 |
| 0430 | [Plugins propose non-personal result columns; the operator takes them over or overrides a personal rating, audited](REDIRECTS.md#0430) | Accepted | 2026-12-08 |
| 0431 | [A consultation whose member can write carries only this conversation's labels](REDIRECTS.md#0431) | Accepted | 2026-12-08 |
| 0432 | [A lead reads a member's server-rendered answer in the member's model view](REDIRECTS.md#0432) | Proposed | 2026-12-08 |
| 0433 | [An agent can keep uploads from its model: with upload ingest off, a file reaches the model as a placeholder only](REDIRECTS.md#0433) | Accepted | 2026-12-08 |
| 0434 | [Labels in a typed workflow action result are localized text](REDIRECTS.md#0434) | Proposed | 2026-12-08 |
| 0435 | [A workflow can start when another workflow's run ends; `channel` and `agent` are no declared trigger kinds](REDIRECTS.md#0435) | Accepted | 2026-12-08 |
| 0436 | [Plugin memory files keep the labels of their turn; outside a turn only a bundled module reads a labelled file](REDIRECTS.md#0436) | Accepted | 2026-12-08 |
| 0437 | [`main` lands without "up to date" via REST squash merge; the merge queue is off](0437-main-lands-without-up-to-date-via-rest-squash-merge.md) | Accepted | 2026-12-08 |
| 0438 | [A conductor run carries a discretion label set](REDIRECTS.md#0438) | Accepted; Superseded in part by 0443 | 2026-12-08 |
| 0439 | [The verifier reads scoped data on behalf of the checked turn](REDIRECTS.md#0439) | Accepted | 2026-12-08 |
| 0440 | [Personnel data in Odoo is reached only behind `hr.records`: what the accounting scope leaves out, how it recognises it, and what remains](REDIRECTS.md#0440) | Accepted | 2026-12-08 |
| 0441 | [A reinstall asks before it adopts kept memory, kernel rows and files](REDIRECTS.md#0441) | Proposed | 2026-12-09 |
| 0442 | [Kernel turn state lives in module-private stores, unattended work is the kernel's own mark, and only a boot handle opens the Conductor action scope](REDIRECTS.md#0442) | Accepted; Superseded in part by [0447](REDIRECTS.md#0447); Superseded in part by [0450](REDIRECTS.md#0450) | 2026-12-09 |
| 0443 | [A finished run's content leaves after the workflow's retention period](REDIRECTS.md#0443) | Proposed | 2026-12-09 |
| 0444 | [A kernel service without a plugin contract is bundled-only](REDIRECTS.md#0444) | Accepted | 2026-12-09 |
| 0445 | [Only bundled modules provide or replace a kernel service name](REDIRECTS.md#0445) | Accepted | 2026-12-09 |
| 0446 | [Plugin-facing services bind to the caller](REDIRECTS.md#0446) | Accepted | 2026-12-09 |
| 0447 | [Only holders the kernel built write kernel turn state, and kernel modules hand out their writers, resets and shared stores as boot handles](REDIRECTS.md#0447) | Accepted | 2026-12-09 |
| 0448 | [A plugin activation is a revocable lease](REDIRECTS.md#0448) | Accepted | 2026-12-09 |
| 0449 | [Kernel code reads a request's identity from the kernel's record, and routes behind the session gate run only with it](REDIRECTS.md#0449) | Accepted | 2026-12-09 |
| 0450 | [The model gateway's state is module-private and its setters are boot handles; the gate slot stays process-wide](REDIRECTS.md#0450) | Accepted | 2026-12-10 |
| 0451 | [Docs state what holds: ADRs record decisions, area specs hold the rules](0451-adrs-record-decisions-area-specs-hold-the-rules.md) | Accepted | 2026-12-09 |
| 0452 | [A channel route runs only with a session, unless its path is the kernel's or the operator's to open](REDIRECTS.md#0452) | Accepted | 2026-12-10 |

### The agent model (0012–0022)

ADRs 0012 to 0022 record one coherent model: agents are virtual employees, the
management layer below them is deterministic, and plugins are only the delivery form.
Their normative detail lives in
[`specs/2042-agents-as-virtual-employees/spec.md`](../../specs/2042-agents-as-virtual-employees/spec.md)
and [`specs/2043-native-facilitators/spec.md`](../../specs/2043-native-facilitators/spec.md);
the binding vocabulary in [`docs/terminology.md`](../terminology.md). Every change to
agents, plugins, channels, models or the kernel conforms to these records. A change that
needs a different direction writes a new ADR that supersedes the affected one; it is
never built against them silently.

> These first records are written *retroactively* — they document decisions that
> were already implemented and proven in the product. New decisions should be
> recorded *before* or *while* they are implemented.
