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
| Product, licence, documentation | `LICENSE`, `README.md`, `docs/` | [0002](0002-mit-license-for-oss-core.md), [0011](0011-readme-as-landing-page.md), [0362](0362-product-name-is-idaria.md) |
| Agent model: virtual employees, envelope, consultation, discretion, triggers | `middleware/packages/harness-orchestrator/src/{routing,management,registry,consultation,discretion}/`, `middleware/src/{agents,triggers,execution}/`, `specs/2042-*` | [0012](0012-agents-are-virtual-employees.md), [0013](0013-speaker-stamping-and-identity-guard.md), [0015](0015-agent-archetypes-and-archetype-plugins.md), [0016](0016-least-privilege-and-the-agent-envelope.md), [0018](0018-consultation-instead-of-delegation.md), [0019](0019-discretion-as-information-flow-control.md), [0020](0020-proactive-agents-with-bounded-triggers.md), [0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md), [0032](0032-tool-caller-principal-is-the-conversation-form.md), [0036](0036-agent-names-are-not-personal-data.md), [0163](0163-agent-runtimes-built-from-config-snapshot-and-reloaded-by-diff.md), [0166](0166-archetype-plugin-database-roles-are-opt-in.md), [0217](0217-character-sliders-are-target-levels-against-a-per-model-baseline.md), [0218](0218-slug-keyed-agent-state-moves-under-the-tombstone-on-delete.md), [0240](0240-schedules-run-in-a-named-time-zone.md), [0241](0241-field-level-interning-exemption-for-kernel-state-tools.md), [0242](0242-unattended-turns-for-routines-and-triggers.md), [0243](0243-routine-cost-per-run-and-on-its-trigger.md), [0244](0244-routine-deliveries-are-context-of-their-chat.md), [0276](0276-chat-pins-carry-the-agent-id.md), [0277](0277-agent-config-writes-carry-a-revision-per-resource.md), [0278](0278-routine-deliveries-travel-as-conversation-context.md), [0279](0279-channel-chats-see-their-routine-deliveries.md), [0288](0288-satellites-are-outbound-only-capability-bridges-agents-stay-on-the-hub.md), [0290](0290-credential-broker-reaches-agents-only-as-a-granted-capability.md), [0355](0355-credential-broker-tools-run-as-the-turns-account.md), [0394](0394-a-personal-credential-is-used-through-the-broker-under-its-owners-grant-for-one-agent.md), [0297](0297-agent-triggers-run-in-the-persons-zone-and-confirm-readably.md), [0298](0298-file-tools-that-answer-into-the-turn-declare-no-effect.md), [0299](0299-an-internal-kroki-renderer-is-a-reader-inside-the-instance.md), [0321](0321-routine-deliveries-reach-an-open-web-chat-as-a-signal.md), [0322](0322-routine-deliveries-and-transcripts-are-appended.md), [0323](0323-deleting-a-chat-or-routine-purges-its-graph-history.md), [0324](0324-a-manual-routine-run-passes-the-firing-budget-checks.md), [0316](0316-streamed-tool-outputs-wait-for-the-answer-egress-check.md), [0366](0366-the-instance-default-agent-holds-only-the-base-modules.md), [0376](0376-a-running-turn-names-its-origin-and-the-turn-that-asked.md), [0377](0377-an-agent-may-carry-an-area-for-grouping-only.md), [0379](0379-a-consulted-agent-answers-as-itself-or-is-not-consulted.md), [0382](0382-consult-offers-only-colleagues-available-to-the-asker.md), [0383](0383-the-identity-judge-reads-long-answers-in-overlapping-windows.md), [0384](0384-an-agent-may-lead-a-team-of-agents.md), [0385](0385-a-workforce-plan-is-data-compiled-into-operator-route-calls.md), [0386](0386-a-leads-team-comes-along-when-its-bot-is-added-to-a-conversation.md), [0387](0387-a-team-assignment-lets-the-lead-ask-its-members-with-their-own-rights.md), [0389](0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md), [0388](0388-a-broad-reach-confirmation-never-covers-a-check-the-operator-has-not-seen.md), [0390](0390-a-turn-keeps-what-colleagues-contributed-and-the-tail-shows-it-as-theirs.md), [0391](0391-a-blocked-draft-gets-one-rewrite-before-the-notice.md), [0400](0400-a-workforce-plan-shows-every-change-and-bounds-its-cost.md), [0401](0401-broad-reach-checks-run-serialised-and-bind-what-each-system-is-reached-for.md), [0410](0410-a-default-agent-confirmation-binds-its-entry-and-the-gate-lock-stays-per-process.md), [0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md), [0413](0413-a-system-module-brings-no-model-facing-tools.md), [0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md), [0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) |
| Facilitators | `middleware/src/services/facilitatorContract.ts`, `middleware/src/execution/`, `specs/2043-*`, plugin repo `idaria-agent-facilitator` | [0022](0022-native-facilitators-as-an-archetype-plugin.md), [0023](0023-facilitator-working-modes-settings-and-channel-readiness.md), [0024](0024-facilitation-closing-procedure-and-result-status.md), [0025](0025-facilitation-contributions-and-decisions.md), [0026](0026-facilitation-sessions-linked-conversations-and-spoken-contributions.md), [0027](0027-agent-reactions-for-quiet-recording.md), [0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md), [0029](0029-facilitator-acceptance-matrix-and-ci.md), [0030](0030-kernel-bounds-closing-scopes-and-the-deadline-wait.md), [0031](0031-audio-meeting-source-split-from-native-facilitators.md), [0287](0287-audio-meeting-source-is-a-teams-plugin-joining-as-the-agents-tenant-user.md) |
| 0424 | [A plugin declares access scopes; the operator binds them to people and groups, and the kernel checks them at routes and tool calls](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) | Accepted | 2026-12-08 |
| Plugin platform: packages, manifest, plugin-api, services, install, activation, routes, database, setup | `middleware/src/plugins/`, `middleware/src/platform/`, `middleware/packages/plugin-api/` | [0001](0001-plugin-distribution-via-signed-zip.md), [0003](0003-capability-based-multi-provider-middleware.md), [0014](0014-plugins-are-only-the-delivery-form.md), [0015](0015-agent-archetypes-and-archetype-plugins.md), [0017](0017-model-gateway-and-execution-contexts.md), [0044](0044-plugins-read-the-graph-through-bounded-services.md), [0046](0046-activation-soft-fail-circuit-breaker-and-typed-result.md), [0047](0047-built-in-plugins-seeded-reconciled-sticky-uninstall.md), [0048](0048-one-ingest-pipeline-and-error-contract.md), [0049](0049-plugin-api-semver-snapshot-and-compat-core.md), [0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md), [0051](0051-plugin-registries-runtime-config-first-wins-and-graceful-degrade.md), [0365](0365-public-registry-default-is-registry-idaria-ai.md), [0052](0052-plugin-routes-auth-modes-and-public-path-grants.md), [0053](0053-service-access-by-declaration-one-provider-per-capability.md), [0054](0054-setup-fields-typed-secrets-in-per-plugin-vault-validated-server-side.md), [0164](0164-declarative-oauth-broker-for-plugins.md), [0166](0166-archetype-plugin-database-roles-are-opt-in.md), [0167](0167-plugin-entity-writes-stay-in-declared-entity-systems.md), [0169](0169-undeclared-plugins-write-no-entities-or-facts.md), [0192](0192-saved-memory-backend-choice-wins-on-every-boot.md), [0193](0193-env-vars-seed-boot-managed-plugin-config-only-when-set.md), [0255](0255-granted-graphpool-covers-only-the-plugins-own-tables.md), [0256](0256-memorystore-plugins-change-only-declared-owned-trees.md), [0257](0257-recall-and-curation-services-are-boundary-only.md), [0285](0285-proof-inclusion-ships-as-the-omadia-proof-plugin-on-the-receipt-chain.md), [0288](0288-satellites-are-outbound-only-capability-bridges-agents-stay-on-the-hub.md), [0289](0289-linear-channel-is-a-third-plugin-with-one-linear-app-per-agent.md), [0298](0298-file-tools-that-answer-into-the-turn-declare-no-effect.md), [0299](0299-an-internal-kroki-renderer-is-a-reader-inside-the-instance.md), [0322](0322-routine-deliveries-and-transcripts-are-appended.md), [0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md), [0395](0395-ctx-http-trusts-an-operator-set-certificate-per-plugin-host.md), [0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md), [0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md), [0408](0408-plugin-facing-kernel-services-are-contract-facades.md), [0409](0409-a-turns-identity-is-the-kernels.md), [0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md), [0413](0413-a-system-module-brings-no-model-facing-tools.md), [0415](0415-a-plugin-tool-reads-the-bound-uploads-of-its-turn-through-a-kernel-service.md), [0416](0416-plugins-resolve-directory-people-through-a-facade-and-templates-gain-value-slots.md), [0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md), [0417](0417-a-workflow-shows-its-steps-phases-and-typed-action-results.md), [0418](0418-remote-mcp-servers-come-from-a-curated-hub-catalog-and-a-plugin-is-granted-named-tools.md), [0419](0419-action-errors-are-typed-take-the-steps-fallback-and-open-a-workflow-incident.md), [0427](0427-plugins-read-the-turns-id-unattended-mark-and-tool-call-through-a-facade.md), [0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md) |
| 0430 | [Plugins propose non-personal result columns; the operator takes them over or overrides a personal rating, audited](0430-plugins-propose-non-personal-columns-the-operator-decides.md) | Accepted | 2026-12-08 |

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
