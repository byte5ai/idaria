# 0430 — Plugins propose non-personal result columns; the operator takes them over or overrides a personal rating, audited

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (Marcel Wege), option C of issue #2588; idaria maintainers.
- **Supersedes:** — (extends [ADR-0091](0091-non-personal-fields-scoped-entries-and-classification.md))

## Context and Problem Statement

The shape classifier masks every text column of a plugin tool result it cannot prove safe
([ADR-0094](0094-privacy-shield-data-plane-boundary.md)). Structural columns of a write tool —
`status`, `operation`, `code`, `next_step`, a host or model name — are masked like a person's name.
The CRM write tools of [ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md)
showed the cost: the model could not read its own refusal codes and had to guess them. On the
field-classification page ([ADR-0091](0091-non-personal-fields-scoped-entries-and-classification.md))
these columns were often rated `personal` (the schema-only verdict on the whole source said
"personal"), and `confirm` on a personal field is refused, so the only way out was typing
entries into `non_personal_fields` by hand. `ToolRegistrationOptions` offered `piiFields`
(always mask) but no way to say the opposite.

Who may say a column is not personal: the plugin that produces it, the operator, or both — and
what may the operator do when the classifier disagrees?

## Decision Drivers

- Clearing a field is a weakening of the Privacy Shield; it stays an operator decision with an
  actor, an audit row and a way back (ADR-0091).
- The plugin author knows its structural columns best; the operator should not have to find the
  names by hand.
- A plugin is not trusted to clear data by itself: a buggy or hostile declaration must not put
  names in front of a model.
- A plugin update must not silently change what an operator approved.
- No new path into the shield: one setting (`non_personal_fields`), one classifier.

## Considered Options

- **A — The declaration applies directly**: the shield clears declared columns like a
  `non_personal_fields` entry.
- **B — Operator override only**: the operator may release a `personal` suggestion with an explicit
  override and an audit entry; plugins declare nothing.
- **C — Declaration as a proposal plus operator override**: the plugin declares; the page shows the
  declaration; the operator takes a plugin's declaration over in one step, and may release a
  personal-rated field one by one with an explicit, audited override.

## Decision Outcome

Chosen option: **C** (owner decision 2026-12-08), because it keeps every clearing an operator
decision while removing the hand work.

- **Contract.** `ToolRegistrationOptions.nonPersonalFields?: readonly string[]` (plugin-api
  1.127.0), on `ctx.tools.register` and `registerHandler`, stored on the native tool registration.
  Each entry names one column of the result rows (`status`, `manager.name`). Entries holding `[`,
  `]`, `,`, `;`, `:`, `/`, a control or a format character, longer than 200 characters, beyond the
  first 200, or listed in the same tool's `piiFields` do not count. The kernel copies and freezes
  the list at registration, so a plugin cannot change it after the operator has seen it. Only a
  plugin's tool declares (a registration with an agent id); a kernel tool has no declaration.
- **A proposal, never an effect.** The Privacy Shield never reads the declaration. A declared
  column stays masked until the operator acts. The page shows the declaration on the field
  (`declaredBy`, reason `plugin_declared`); the field's status stays the classifier's.
- **Take-over per plugin.** `GET /admin/privacy/field-classification/declared` lists each
  declaring plugin with the fields a take-over would apply (`openFields`), the fields that need an
  override, the declared fields to review one by one, and how many declared columns were never
  seen. `POST …/declared/:pluginId/accept {ids}` takes over exactly the fields the admin saw: the
  scoped entry (`<tool>:<scope>/<column>`) for each listed field the plugin still declares and
  whose live status is still `suggested` or `needs_clarification` — including scope `-`, whose
  `no_scope` cap the declaration answers. It is one bulk batch (ADR-0091: one config write under
  the plugin lock, compare-and-set decisions, one audit row per field naming the declaring plugin,
  undoable while it is the latest batch); each decision records basis `plugin_declared`. Skipped,
  with a reason: fields rated `personal`, fields whose sampled values were a name near-miss
  (`detector_hit`: the admin confirms them one by one), fields the setting already covers, any
  field an admin decided on before (reject, keep masked, revert, or a decision the field drifted
  from), a revoked auto-approval, a field the plugin no longer declares. Undoing a take-over
  records `revert`, so its fields are the admin's to confirm one by one afterwards.
- **Override of a personal rating.** `POST …/:id/decision` with `action: confirm` and
  `override: true` releases a field whose status is `personal` (or a revoked auto-approval of a
  field that is personal now). Without the flag the confirm stays 409 `action_not_allowed`, now with
  `overridable: true`; the flag on any other field is 409 `override_not_applicable`. The decision
  records basis `operator_override`; the audit action is `privacy.field_override`, its `before`
  lists the reason codes overridden (codes only, never a value). The UI asks for an explicit
  confirmation with a warning. The override never covers what masks regardless of the setting: the
  C0 identity booster and a tool's `piiFields` (ADR-0091 "masking wins").
- **A plugin update changes the proposal, not the approval.** A newly declared column appears as a
  new proposal. A column a later version no longer declares keeps its entry, but a field taken over
  from the declaration shows `confirmed_conflict` with `declaration_withdrawn` until the operator
  acknowledges (`confirm`, the approval becomes the operator's own) or reverts — also when the
  new version declares nothing at all. Only while the tool is registered: an inactive plugin says
  nothing about its columns. The flag is a live overlay: the list, `GET …/declared` and a
  decision see it; the stored status, the nav badge and "new since your last visit" do not. The decision basis lives
  in `privacy_field_candidates.decision_basis` (migration 0146).
- **Auto-approval is unchanged.** A declaration neither makes a field eligible for, nor excludes it
  from, the recompute's auto-approval (ADR-0091).

### Consequences

- 🟢 **Good:** A plugin author ships the list of structural columns once; the operator clears them
  with one click, and the model reads its codes.
- 🟢 **Good:** Every clearing still has an operator as actor, an audit row and a way back; a
  plugin cannot clear anything by itself, and an update cannot widen or silently narrow an
  approval.
- 🟢 **Good:** The override replaces hand-edited entries for personal-rated fields with an audited,
  reversible decision on the page.
- 🔴 **Bad (accepted residual):** a take-over trusts the plugin's column names; a column that holds
  names in some rows (a free-text `message`) reaches the model in clear once taken over. The page
  shows the declaring plugin and the classifier's reasons, and fields rated personal are excluded
  from the take-over.
- 🔴 **Bad (accepted residual):** the override lets an operator clear a field the classifier rates
  personal, also a person-model field. The operator could already do this by typing an entry; the
  override makes it explicit and audited rather than new.
- ⚪ **Neutral:** a withdrawn declaration shows on the page and in `GET …/declared`, not in the nav
  badge or "N new since your last visit" (the recompute stores the status without the overlay).
- 🔴 **Bad (accepted residual):** a take-over also applies declared fields the name detector could
  not vet (`name_detector_unavailable`); without C1 nothing tells a structural column from one that
  holds names, and the declaration is the operator's evidence.

## Pros and Cons of the Options

### A — The declaration applies directly

- 🟢 Zero operator effort.
- 🔴 A plugin clears data by itself; one wrong entry sends names to a model on every install —
  against ADR-0091's "clearing is an operator decision".

### B — Operator override only

- 🟢 No contract change.
- 🔴 The operator still has to find each structural column and override it one by one, on every
  instance; the plugin's knowledge is lost.

### C — Proposal plus override

- 🟢 Plugin knowledge, operator decision, audit and undo.
- 🔴 One more input on the page and a decision basis to store.

## More Information

- Code: `middleware/src/privacy/fieldClassification/declared.ts`, `declaredRoutes.ts`, `routes.ts`
  (override), `bulk.ts` (`applyConfirmBatch`), `store.ts` (`decision_basis`);
  `middleware/packages/plugin-api/src/pluginContext.ts` (`ToolRegistrationOptions.nonPersonalFields`);
  `middleware/packages/harness-orchestrator/src/nativeToolRegistry.ts`;
  `middleware/src/platform/pluginContext.ts`; migration `0146_privacy_field_decision_basis.sql`.
- Tests: `middleware/test/privacyPluginDeclaredNonPersonal.test.ts`.
- Operator UI: `byte5ai/idaria-admin` `src/features/privacy/fields/`.
- Issue #2588; ADR-0091, ADR-0094, ADR-0421.
