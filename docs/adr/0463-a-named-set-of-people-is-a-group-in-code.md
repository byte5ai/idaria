# 0463 — A named set of people is a `group` in code, its people are `members`; `role` and `holder` are gone from that meaning

## Status

Proposed

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, three records. Each decision stands otherwise.
  [ADR-0110](0110-principal-is-a-typed-user-or-role.md): the name of the second principal
  kind, its field and its wire form (`{ kind: 'role', roleKey }`, `role:<key>`).
  [ADR-0130](0130-conductor-human-steps-awaits-roles-and-approval.md): the names in "Principals
  are `user:<id>` or `role:<key>`", `RoleHolderRegistry`, `no_role_holder`, `roleStore` and
  `roleHolderResolver`.
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md):
  the clause "the code name stays `role`".
  The boot handles of
  [ADR-0442](0442-kernel-turn-state-is-module-private-per-instance-and-its-setters-are-boot-handles.md)
  keep their rule and follow the rename (`setGroupMembership`, `setPrincipalGroups`,
  `installedPrincipalGroups`).

## Context and Problem Statement

A named set of people that an administrator keeps (who may approve an expense, who may reach an
agent, who may read HR absences) was called a *role* in code: `role:<key>` principals,
`conductor_roles`, `RoleSourceRegistry`, `/conductors/roles`. Its people were *holders*. The
product calls it a *group* and its people *members* (ADR-0424, owner decision; glossary of
2026-12-08). ADR-0424 kept the code name on purpose.

`role` has at least eight other meanings in this repository: the role of a model message, the
job a model does, a database role, the role of an account, an Entra app role, an agent's job
description, an archetype's role contract, the role of a conversation reservation. A reader of
`role` has to work out each time which one is meant, and the people-group meaning was the one
the product no longer uses. On 2026-12-11 the owner decided that the code follows the product
words as a hard cut: the old names disappear from identifiers, routes, fields, stored data and
model-facing text, with no alias and no dual read.

Two questions had to be answered before the cut. `@idaria/channel-sdk` already has a `ScopeId`
of kind `group` with the wire form `group:<groupRef>`: can a principal `group:<key>` and that
scope id ever be confused? And what happens to data and plugins that still carry the old names?

## Decision Drivers

- One word per thing: the code names what the product names.
- `role` keeps its other meanings; only the people-group meaning moves.
- A principal string decides who is reached and who may approve. A stored `role:<key>` that is
  no longer read is an approval nobody gets or an agent nobody reaches.
- The audit trail is a record. It is not rewritten to fit a later vocabulary.
- A plugin author whose template still says `role` must read what to change.

## Considered Options

- **A — Hard cut: `group` and `member` everywhere, stored data migrated, old spelling refused**
- **B — Rename the code, keep reading `role:<key>` and `kind: 'role'` as aliases**
- **C — Keep `role` in code (ADR-0424 as it was)**
- **D — A different prefix for the principal (`people:<key>`) to stay clear of `ScopeId`**

## Decision Outcome

Chosen option: **A**.

1. **The principal.** `Principal` is `{ kind: 'user', userId } | { kind: 'group', groupKey }`;
   the wire form is `user:<id>` / `group:<key>` (`@idaria/channel-sdk` `principal.ts`). The
   canonicalisation of ADR-0110 is unchanged: a user id is trimmed and lower-cased, a group key
   is trimmed only. `parsePrincipal('role:x')` is `undefined`, like any unknown prefix.
2. **Member, not holder.** The people of a group are its members: `GroupMemberSource`
   (`membersFor`), `GroupMemberRegistry` (`resolveMembers`), `MemberLookup.members`,
   `conductor_group_members.member_id`, `POST /groups/:key/members` with `memberId`, run error
   `no_group_member`, diagnostics `group_has_no_members`. **`holder` stays where it never meant
   a group:** the holder of an await (`resolveAwaitHolders`, `AwaitResponderNotHolderError`,
   `not_a_holder`, `resolvedHolders` of the pending-awaits answer; an await's holder may be a
   single user), the per-delivery diagnostic `holder_unreachable` (the recipient of one
   delivery, group member or not), the holder of a conversation reservation, of a lock, and the
   kernel-built holders of ADR-0447.
3. **Names that changed.** Packages: `GroupSource`, `GroupSourceRegistry` (`groupsFor`,
   `resolveGroups`), `GroupLookup.groups`, `GrantStore.groupGrants` / `groupDenials`,
   `grantToGroup` / `denyToGroup` (channel-sdk); `GroupMembership`, `PrincipalGroups`
   (`{ groups, incomplete, partial }`), `installedPrincipalGroups`, option `inGroup`,
   `audienceGroupSources` (orchestrator); graph `human.principal.kind: 'group'`, slot kind
   `groups`, placeholder `slot:group:<key>`, `KnownRefs.groupKeys`, `unknown_group_ref`
   (conductor-core); `TargetedSendResult.resolution` `{ kind: 'group', members, partial }`
   (plugin-api). Kernel: `ConductorGroupStore` (`createGroup`, `deleteGroup`, `listGroups`,
   `addMember`, `removeMember`), `groupMemberResolver.ts`, `groupMembership.ts`,
   `PostgresGrantStore.groupGrants` and its siblings, `groupChangeAuditEntry`.
   HTTP: `/api/v1/operator/conductors/groups`, `/groups/:key`, `/groups/:key/members`, answers
   `{ groups }`, `{ group }`, `{ members }`, codes `conductor.group_*`;
   `/api/v1/admin/audience-grants/groups` and `/groups/deny` with `groupKey`; availability and
   access-scope bindings take `group:<key>`. The reserved workflow slug `roles` is free again,
   `groups` is reserved.
4. **Stored data is migrated, in two series.** Core `0154_group_principals.sql`:
   `audience_role_grants` / `audience_role_denials` become `audience_group_*` with `group_key`;
   `role:<key>` in `agent_availability_principals` and `plugin_access_scope_grants` becomes
   `group:<key>` and both CHECKs follow; the kind `role` in the credential tables, in
   `audience_direct_*` and in `dev_job_gates` becomes `group`; `dev_repos.approver_role_key`
   becomes `approver_group_key`. Conductor `0023_groups.sql`: `conductor_roles` becomes
   `conductor_groups`, `conductor_role_assignments` becomes `conductor_group_members`
   (`group_key`, `member_id`), the change trigger and its function follow,
   `conductor_awaits.principal_kind` and its CHECK, the run error code `no_role_holder`, the
   graphs of workflow versions and drafts, and the template manifests (principal kind,
   `slot:role:` placeholders, `slots.roles`). Both files are idempotent and declare their
   column renames for `scripts/migration-reapply-skips.mjs`. `test/groupRenameMigrations.pg.test.ts`
   runs them against rows written by the files before them.
5. **What is not rewritten.** Rows of `admin_audit` keep their action (`conductor.role_created`,
   `conductor.role_holders_change`, …) and target (`conductor-role:<key>`); new rows are
   written as `conductor.group_*` and `conductor-group:<key>`. A reader of the audit trail sees
   both spellings as data, split at the update; no code treats one as an alias of the other.
   Also untouched: `error_message` texts and the `actor` blob of run steps (records),
   `conductor_ephemeral_run_state.state` (a plugin's working memory, not the kernel's shape),
   applied migration files, accepted ADRs, the changelog and `specs/`.
6. **The old spelling is refused, by name where an author meets it.** A workflow graph with a
   human principal of kind `role` or a `slot:role:` placeholder fails validation with
   `retired_principal_kind`; a template manifest with `slots.roles` fails with
   `template_retired_slot_kind`. Both messages say what to write
   (`conductor-core` `retiredNames.ts`). This covers templates a plugin ships: they pass the
   same check at install. A targeted send to `role:<key>`, an availability entry or an
   access-scope binding in the old form is refused as an invalid principal, with a message that
   names `group:<key>`. Nothing rewrites an old value on load.
7. **A workflow with the slug `groups` is renamed by the migration.** `/conductors/groups`
   would shadow `/conductors/:slug` for it. Refusing the update was considered and dropped:
   no version of the kernel can change a slug, and deleting a workflow with run history only
   marks it removed and keeps the slug, so a refusal could only be unblocked with hand-written
   SQL on the production database. Conductor `0023_groups.sql` therefore gives a live workflow
   whose slug is `groups` (compared in lower case, as the router does) the first free of
   `groups-workflow`, `groups-workflow-2`, `groups-workflow-3`, …, and rewrites
   `triggers[].sourceWorkflows` of published versions and drafts that name it. A removed
   workflow (`reaped_at` set) is left alone: nothing routes to it. Each rename raises
   `NOTICE conductor.reserved_slug_renamed: …` with the workflow's id and both slugs, and the
   Conductor migrator writes notices of that form to the boot log. The core file checks
   nothing. Accepted: addresses outside the kernel that carry the old slug (bookmarks, callers
   of the workflow's routes and webhook) stop working and have to follow;
   `conductor_template_instantiations.workflow_slug` keeps the slug the workflow was created
   under.
8. **`group:` is the prefix of two wire forms, and they cannot meet.** A principal
   `group:<key>` names a Conductor group an administrator keeps. A `ScopeId`
   `{ kind: 'group', groupRef }`, written `group:<groupRef>`, is the owner scope of a skill or
   a memory partition; its `groupRef` is a Teams team. The evidence from the code:
   - **Types.** `Principal` and `ScopeId` are different unions with no field in common but
     `kind`; one carries `groupKey`, the other `groupRef`. A function that takes one does not
     compile with the other.
   - **Parsers.** `parsePrincipal` is called in eleven places (`accessScopes/`,
     `channels/ownIdentity*`, `channels/targetedDeliveryService`, `conductor/groupMembership`,
     `routes/managementLayer`, `routes/operatorAgents`), always on a binding, an availability
     entry, a targeted-send request or a routing principal. `parseSessionScope` is called in
     seven (`attachmentBinding`, `tools/publishAccess`, `tools/sandboxScopeKey`,
     `services/skillLifecycleStore`, `services/skillResolver`), always on a turn's session
     scope or on `skills.owner_scope`. No module calls both.
   - **Columns.** Principal strings are stored in `agent_availability_principals.principal`
     and `plugin_access_scope_grants.principal`, written only through `formatPrincipal`. Scope
     strings are stored in `skills.owner_scope` and `attachment_scope_bindings.scope_ref`,
     written only through `formatSessionScope`. No column holds both, and the other principal
     columns store kind and reference apart (`principal_kind`, `principal_ref`).
   - **Maps and comparisons.** The one prefix test on a principal,
     `allowed.startsWith('group:')` in `managementRouter.ts`, runs over availability entries
     and compares them with the sender's routing principal, which `turnPrincipal` /
     `channelUserPrincipal` always produce as `user:…`. A sender cannot present a `group:`
     principal. `publishAccess.principalForScope` builds a principal from a scope only for
     kind `personal`; a group scope yields none.
   - **What a mix-up by a caller would do.** A plugin that hands a scope string to a targeted
     send gets "this group has no members" instead of "not a valid principal", unless an
     administrator created a group whose key is that team id. That is a worse message, not a
     wrong recipient. Nobody produces a `group:` session scope today: the only writer of the
     kind is the skill promotion route.
   `test/groupPrincipalScopeSeparation.test.ts` pins the first three and the routing rule. The
   two key spaces are not merged here; whether a skill's group and a Conductor group should be
   one thing is a separate decision.
9. **A guard keeps the old spelling out.** `test/groupVocabularyGuard.test.ts` fails on the
   identifiers, literals, routes and stored names that only the people-group meaning had, in
   `middleware/src`, `middleware/packages` and `middleware/test`. It does not forbid the words
   `role` and `holder`. Its allow-list names each file that may carry an old name and why.

### Consequences

- **Good:** one word for the thing in product, UI, API, database and code; `role` in the code
  is always one of its other meanings.
- **Good:** stored principals, kinds, graphs and manifests are in the new form after the
  update; the kernel has one reading path.
- **Bad, accepted (residual risk): no rollback past the migrations.** The self-updater
  (ADR-0156) can put the previous image back, but the tables, columns, CHECKs and stored
  principals stay renamed. The older kernel then fails on `conductor_roles` and
  `audience_role_grants` and does not read `group:` principals. `docs/upgrading.md` says so
  and asks for a database backup before the update. The two series run one after the other; a
  crash between them leaves one renamed and one not, and the next boot finishes the second.
- **Bad, accepted:** every consumer must switch with the kernel. The Operator UI
  (`byte5ai/idaria-admin`) calls the routes and sends the principals; an old UI against this
  kernel gets 404 on `/conductors/roles` and its availability and binding saves are refused.
  The pin in `admin-ui.json` moves in the same release.
- **Bad, accepted:** channel plugins compiled against `@idaria/channel-sdk` and plugins that
  read `TargetedSendResult.resolution` or ship Conductor templates must follow
  (plugin-api major, ADR-0049). Their old templates are refused by name (point 6).
- **Bad, accepted:** `dev_repos.approver_role_key` and `dev_job_gates.principal_kind` are
  renamed although no kernel code reads them; their reader is the dev-platform plugin, which
  must follow.
- **Neutral:** the bundled templates change their German and English texts
  ("Freigaberolle" → "Freigabegruppe"), and the workflow builder's prompt says `group`; the
  builder model then writes graphs the validator accepts.

## Pros and Cons of the Options

### A — Hard cut

- Good: one name, one reading path, no alias to remove later.
- Bad: no rollback, and every consumer switches in the same release.

### B — Rename the code, keep reading the old forms

- Good: an older UI or plugin keeps working for a while.
- Bad: two spellings of a string that decides who may approve; every comparison and every
  CHECK would have to know both, and the alias has no natural end. The owner ruled it out.

### C — Keep `role` in code

- Good: no migration.
- Bad: the product word and the code word stay apart, and `role` keeps a ninth meaning.

### D — A different prefix for the principal

- Good: no shared prefix with `ScopeId`.
- Bad: a third word for one thing. The shared prefix is harmless (point 8), so the price buys
  nothing.

## More Information

- Glossary: `docs/terminology.md` (PR #2977, ADRs 0453–0457); owner decisions of 2026-12-11.
- Migrations: `middleware/migrations/0154_group_principals.sql`,
  `middleware/src/conductor/migrations/0023_groups.sql`.
- Tests: `middleware/test/groupRenameMigrations.pg.test.ts`,
  `middleware/test/groupVocabularyGuard.test.ts`,
  `middleware/test/groupPrincipalScopeSeparation.test.ts`,
  `middleware/packages/conductor-core/test/retiredNames.test.ts`.
- Upgrade notes: `docs/upgrading.md`, "the people-group `role` is `group`".
- Follow-ups outside this repository: `byte5ai/idaria-admin` (routes, fields, principal
  pattern, message key `no_group_member`), the plugin repositories (channel-sdk symbols,
  targeted-send result, templates, dev-platform columns).
