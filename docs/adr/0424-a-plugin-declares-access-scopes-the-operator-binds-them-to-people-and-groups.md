# 0424 — A plugin declares access scopes; the operator binds them to people and groups, and the kernel checks them at routes and tool calls

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** owner (decisions of 2026-12-08 on direction, administrators, unattended runs,
  first delivery and the product term), idaria maintainers
- **Supersedes:** none. Adds to [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md)
  and [ADR-0114](0114-teams-sso-route-auth-verified-by-the-kernel.md);
  [ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md) stays as it is.

## Context and Problem Statement

A plugin route knows two kinds of caller: a signed-in account, which is always an administrator
(ADR-0113), and, on a `teams-sso` route, a member of the bot's tenant (ADR-0114). Neither says
what the person may see. A plugin that serves data meant for one part of the organisation, such
as personnel data, cannot ask the kernel "is this caller one of them", and a tool cannot ask who
its answer will reach beyond the agent's grant
([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)). ADR-0114 left narrowing the reach
of a Teams tab to Entra's "Assignment required" or to code in each handler.

The kernel already holds the parts of an answer. Groups with late-bound holders exist as the
Conductor's roles ([ADR-0130](0130-conductor-human-steps-awaits-roles-and-approval.md)) and decide
agent availability as `role:<key>`. The audience floor intersects what the people in a
conversation may do, per tool call ([ADR-0016](0016-least-privilege-and-the-agent-envelope.md),
[ADR-0019](0019-discretion-as-information-flow-control.md)). Plugin permissions are declared in
the manifest and granted by the operator
([ADR-0050](0050-plugin-database-access-declared-granted-and-kernel-run-migrations.md), ADR-0052,
[ADR-0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md)).

How does a plugin restrict a route or a tool to some people, without a second role system and
without each plugin keeping its own list?

## Decision Drivers

- One group concept. A person's membership means the same for availability, for tools and for
  routes.
- The plugin names what needs protecting; the operator decides who gets it. A plugin never names
  people.
- Fail closed: an unbound scope, a caller the kernel cannot name, a partial membership lookup,
  readers the kernel cannot establish and a kernel that does not know scopes all end in a
  refusal.
- Work nobody watches keeps working: a schedule or a workflow step that an operator gave an
  agent must not stop because no person is there to hold a scope.
- Existing plugins and existing accounts keep working unchanged.
- It must work without an Entra tenant, and for Teams tabs, where the caller has no account.
- No permission model that nothing enforces (the driver of ADR-0113), and no claim the model
  does not keep: where a scope narrows nothing today, this record says so.

## Considered Options

The model:

- **A — Fixed account roles** (admin / member / viewer) on `users.role`.
- **B — Access scopes declared in the manifest, bound by the operator to people and groups,
  checked by the kernel.**
- **C — Entra group membership checked by the plugin.**
- **D — Each plugin keeps its own allow-list.**
- **E — Freely defined roles with a permission matrix in the kernel.**

Administrators and a scope:

- **AD1 — An administrator holds every scope.**
- **AD2 — An administrator holds a scope only after binding it to themselves.**

Who counts as an administrator outside the browser session:

- **K1 — Nobody.** Administrator status exists only in a signed-in session.
- **K2 — A caller whose Entra object id is that of an active administrator account.**
- **K3 — A caller whose e-mail address or sign-in name matches an account's.**
- **K4 — A channel account an operator linked to an account**
  ([ADR-0280](0280-channel-account-link-is-an-operator-offer-redeemed-by-the-channel.md)).

A scoped tool in an unattended turn, one that no person's message started (a schedule, a
trigger, a workflow step, an API key call):

- **U1 — It does not run.**
- **U2 — It runs under the agent's grant alone, and each such run is recorded.**

## Decision Outcome

Chosen: **B**, with **AD1**, **K2** and **U2** (owner decisions, 2026-12-08). B is the only
model that covers the browser page, the Teams tab and the tool call with one rule, and it is
built from mechanisms the kernel has. K2 is the closed choice among those that keep AD1 true for
one person across surfaces. U2 keeps scheduled and triggered work running and names its price:
for an unattended run the agent's grant is the boundary, not the scope (point 8).

### 1. Declaration

`permissions.access_scopes` in `manifest.yaml` is a list of `{ id, label, reason }`. `id`
matches `^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)*$` and is at most 64 characters; `label` and
`reason` are a locale map or a bare string, which reads as English; at most 16 entries.
`parseAccessScopesDeclaration` (`@idaria/plugin-api`, `accessScopes.ts`) is the one reader, for
the kernel's catalogue loader and for tooling that checks a manifest. An entry that is not valid
is left out with a warning and never repaired. Leaving out is the closed direction here: a route
or tool that names a scope the kernel did not read fails to register (points 6 and 8).

The kernel names a scope `<plugin id>:<id>`. A plugin cannot declare, ask for or check another
plugin's scope.

### 2. A scope is a capability, bound by the operator

A scope is held as the capability `scope:<plugin id>:<id>` (`accessScopeCapability`). No
wildcard covers it: there is no `scope:*`, and `tool:*` does not include it.

The operator binds a scope to people and groups on the plugin's one consent surface
(`GET|PUT /api/v1/admin/runtime/installed/:id/grants`, revision-checked,
[ADR-0216](0216-operator-config-writes-carry-an-expected-revision.md)). Who bound it comes from
the session. Consent never exceeds the declaration: a scope the installed manifest does not
declare cannot be bound, and a binding whose scope a later version no longer declares is
orphaned and grants nothing. A binding names a person or a group, never an API key
([ADR-0101](0101-api-keys-as-second-authentication-method.md)) and never an agent.

A scope nobody is bound to admits administrators only (point 4).

### 3. People and groups

- **A group is a Conductor role.** `role:<key>` in a binding is resolved through the holder
  registry of ADR-0130, the one an await and agent availability use. The product calls it a
  *group* (owner decision); the code name stays `role`. A partial lookup confers no membership:
  with a holder source unavailable the answer is "does not hold", never the shrunken list.
  Membership may be read from a snapshot no older than the one availability uses (30 s).
- **A person is named as availability names them**
  ([ADR-0110](0110-principal-is-a-typed-user-or-role.md), `channelUserPrincipal`):
  `user:<e-mail>` where a sign-in provider, a verified token, the directory or a channel vouches
  for the address, else `user:<channel user kind>:<id>`. The operator binds the same reference
  they already use for availability.

### 4. Administrators hold every scope

An administrator holds every scope of every plugin, bound or not. This is today's reach of an
administrator and stays so. The kernel reports how a scope is held (`binding`, else
`administrator`) and records use that rests on administrator status alone (point 10).

The kernel decides who is an administrator, per kind of caller, by a key it holds itself:

| Caller | Administrator when |
|---|---|
| `session` route | always. Every account is an administrator (ADR-0113), and the session gate has just evaluated the account. |
| `teams-sso` route | the token's tenant is the tenant the instance's Entra sign-in is configured for, **and** `users` holds a row with `provider = 'entra'` and `provider_user_id` equal to the token's `oid`, **and** that account is active and passes the standing check a session of it passes on every request (the allow-list of ADR-0113, read against the account's stored address, not a token claim). |
| A person a turn's answer reaches | the turn is a web chat turn and the person is its account ([ADR-0182](0182-web-and-api-turns-carry-an-account-or-key-origin.md), [ADR-0409](0409-a-turns-identity-is-the-kernels.md)); or the person is a Teams participant whose Entra object id meets the three conditions of the row above for the tenant of the bot the turn arrived on. |

Everything else is "not an administrator": no Entra sign-in on the instance, another tenant, no
such row, a disabled account, an address off the allow-list, a store that cannot answer. Such a
caller may still hold a scope through a binding. The object id of a Teams participant is the
Teams channel's statement, trusted exactly as far as
[ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md) checks it,
as for per-person tokens
([ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)).

An account that signs in with a local password is an administrator in the browser and nowhere
else: nothing the kernel verifies ties it to an identity on a channel.

### 5. What a scope narrows today

| Where | Who passes |
|---|---|
| A `session` route with a scope | every signed-in account, because each is an administrator. The scope narrows nothing here until accounts without administrator rights exist. |
| A `teams-sso` route with a scope | administrators (point 4) and people the scope is bound to. Every other tenant member is refused. |
| A scoped tool in a web chat | the account, always. |
| A scoped tool in a channel conversation | only when every person present is bound or an administrator. |
| A scoped tool in an unattended turn | always, under the agent's grant. The scope narrows nothing here; the run is recorded (points 8 and 10). |

### 6. Routes

`ctx.routes.register(prefix, router, { auth, scope })`. The stack of ADR-0052 becomes disposed
guard → auth → scope → body parser → router. `scope` is allowed with `session` and `teams-sso`;
with `public` or `custom` the registration throws, because the kernel knows no caller there, and
it throws for a scope the installed manifest does not declare. A caller without the scope gets
`403 access.scope_required` in the envelope of
[ADR-0104](0104-json-error-envelope-and-terminal-handler.md); the body names no scope and no
group. The reason goes to the server log.

### 7. The caller of a route

On every `session` and `teams-sso` route of a plugin, scoped or not, the kernel states the
caller as `req.idariaCaller` (`RouteCaller`: `kind`, `principal`, `administrator`, and the
scopes of this plugin the caller holds, each with how). It removes any value already there and
sets none on `public` and `custom` routes. The person is:

- `session`: `user:<e-mail of the session>`.
- `teams-sso`: the token's `oid` must name an active directory person of the token's tenant
  (ADR-0300); the principal is that person's mail address, or their sign-in name where they have
  none. A person the directory does not list, or lists as deprovisioned, has no principal. Where
  no directory source is registered for the tenant, the sign-in name in the verified token is
  used; a token without one has no principal.

A caller without a principal holds no scope through a binding.

A handler that decides more finely than one scope per prefix uses `requireRouteScope(req, id)`
or `routeScopeGuard(id)` from plugin-api, or asks `ctx.accessScopes.routeCallerHolds`, which
reads bindings again for a response that stays open.

### 8. Tools

A tool states the scope it needs where it registers:
`ctx.tools.register(spec, handler, { accessScope })`. The registration throws for a scope the
installed manifest does not declare.

In a turn a person started, the kernel runs such a tool only when every person the turn's
answer reaches holds the scope. It asks per call, with the audience the floor enumerates (ADR-0019), so someone who joins
between two calls counts for the second. A reader the kernel cannot resolve, an unreadable
roster and a partial membership lookup are refusals. The refusal reaches the model as the tool's
result, in the kernel's words; the handler is not called.

The agent's grant still decides whether an agent has the tool at all (ADR-0393). In a turn a
person started, the scope is a second condition, never a replacement.

**Unattended turns (U2).** A turn is unattended when no person's message started it: a schedule
outside the web chat, a trigger, a workflow step, a call with an API key (a key is not a person,
ADR-0101). The kernel states this from the origin of the turn, which it holds itself (ADR-0409);
a plugin cannot declare a turn unattended. In such a turn a scoped tool runs under the agent's
grant alone. **The agent's grant is then the whole protection:** whoever can have that agent
schedule or trigger work can have the tool's result delivered wherever the agent delivers,
whether or not the people there hold the scope. An operator therefore grants a scoped tool only
to agents whose unattended output may reach everyone those agents reach. Each such run is
recorded before the tool runs (point 10).

Unattended is a kind of turn, not a failure. A turn a person started whose readers the kernel
cannot establish (an unreadable roster, a participant it cannot resolve, a membership source
that is down) is not unattended; it is refused, as above.

`ctx.accessScopes.turnAudienceHolds(id)` answers for a tool that serves data of more than one
scope and decides per call: `held` when every reader holds the scope, `unattended` with the
kind of turn when no person started it, else `refused` with a reason. On `unattended` the
plugin decides whether its data should flow; the kernel records the answer like a run.

### 9. A kernel that does not know scopes

An option the kernel ignored would leave a route or a tool open while its plugin believes it
restricted. Three things prevent that:

- `ctx.accessScopes` exists only on a kernel that enforces scopes, for a plugin that declares
  one. A plugin registers a scoped route or tool only when it is present.
- `requireRouteScope` and `routeScopeGuard` refuse when the host stated no caller.
- A plugin that uses scopes names the kernel version that enforces them in `compat.core`
  ([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md)).

The contract (plugin-api 1.123.0) lands before the enforcement. A kernel that has the types and
not the check refuses a registration that names a scope, so the activation fails where an
operator sees it (`platform/accessScopeRegistration.ts`), and publishes no `ctx.accessScopes`.

### 10. Audit

`access_scope.grant` and `access_scope.revoke` join `AuditAction`, with plugin, scope and
principal in `before`/`after` and the session's account as actor
([ADR-0100](0100-admin-audit-trail-one-actor-rule.md)).

`access_scope.admin_use` records that an administrator's access rested on their status alone:
one row per account, scope and UTC day, with the account as actor and the surface (`route` or
`tool`) in `after`. The kernel keeps the "already written today" set in memory, so a restart may
write a second row for a day. The write is best-effort and loud, as ADR-0100 has it where the
row is not the guarantee: the administrator's reach does not depend on it. Use covered by a
binding writes no row.

`access_scope.unattended_use` records that a scoped tool ran, or `turnAudienceHolds` answered
`unattended`, in an unattended turn: one row per turn and scope, with the agent, the plugin, the
scope, the tool, and what started the turn (`schedule`, `trigger`, `workflow` or `api_key`, with
the id of the routine, trigger, run or key) in `after`, and the kernel as actor
(`system:access-scope`); no person acted. Here the row is the guarantee in the sense of
ADR-0100, because nobody is present to notice the run: it is written first, and when it cannot
be written (no audit store, a failed write) the call is refused. A run every five minutes
writes a row every five minutes.

Refusals go to the server log with scope and reason, never to a response.

### 11. What the UI may show, and what does not change

`GET /api/v1/ui/navigation` omits entries whose route needs a scope the caller lacks, and
`GET /api/v1/auth/me` lists the caller's scopes. Both are convenience; the route check is the
boundary.

`users.role` stays `'admin'`. This record adds no account role.

### Consequences

- 🟢 **Good:** "Only these people" becomes a manifest entry and an operator choice. No plugin
  validates identities or keeps lists.
- 🟢 **Good:** The accepted reach of ADR-0114 (every tenant member) can be narrowed per route
  without Entra configuration or handler code.
- 🟢 **Good:** A tool that reads restricted data stops answering into a conversation where
  someone present may not see it.
- 🟢 **Good:** Additive. A plugin without scopes and a kernel without bindings behave as before,
  and an update that adds a scope never locks an administrator out.
- 🔴 **Bad (accepted, owner decision):** "Only these people" always includes every
  administrator. A scope separates people who are not administrators; it does not constrain an
  administrator, and `access_scope.admin_use` is a record, not a control.
- 🔴 **Bad (accepted):** On `session` routes a scope narrows nothing today (point 5). A browser
  page with restricted data is open to every account until accounts without administrator
  rights exist.
- 🔴 **Bad (accepted):** A scope protects against callers, not against plugin code. A plugin
  runs in the kernel process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md))
  and can ignore its own declaration.
- 🔴 **Bad (accepted, owner decision):** In an unattended turn the agent's grant is the only
  boundary. A scoped tool granted to an agent answers into whatever that agent's schedules,
  triggers and workflow steps deliver to, and to every API key that may address the agent.
  Someone who does not hold the scope but can have the agent schedule work can receive its
  result that way. `access_scope.unattended_use` makes each such run visible afterwards; it
  prevents none.
- 🔴 **Bad:** On an instance without an audit store a scoped tool does not run unattended at
  all, because its row cannot be written.
- 🔴 **Bad:** A binding follows the address. When an address passes to another person, the
  binding does too until the operator removes it; deprovisioning (ADR-0300) ends the person's
  reach on `teams-sso` routes, not the binding.
- 🔴 **Bad:** A person known under two principals (a mail address and a channel id, or two
  sign-in providers, ADR-0113) needs two bindings or a group that holds both.
- 🔴 **Bad:** After an update that adds a scope to a `teams-sso` route, the page is closed to
  everyone but administrators until the operator binds the scope.
- 🔴 **Bad:** A removed group member keeps access for as long as the membership snapshot lives.
- ⚪ **Neutral:** Follow-ups with their own records: Entra groups as a holder source for groups;
  accounts without administrator rights (which makes point 5's first row narrow); readers for
  scheduled and triggered runs, so that a scope can bound what they deliver; read-access audit
  beyond `admin_use` and `unattended_use`.

## Pros and Cons of the Options

### A — Fixed account roles

- 🟢 Gives least privilege among operators, the gap ADR-0113 names.
- 🔴 Does not express a business restriction such as "personnel only", and does nothing for
  Teams tab callers, who have no account.
- 🔴 Every admin route assumes "session means administrator"; all of them must be found and
  classified first.

### B — Declared scopes bound by the operator

- 🟢 Covers session routes, Teams tabs and tools with one rule; reuses groups, the audience
  floor and the consent surface.
- 🔴 Adds a concept operators must learn and assign.

### C — Entra groups checked by the plugin

- 🟢 No assignment work where Entra groups already mirror the organisation.
- 🔴 No answer for installs without Entra or for local accounts; needs a group read permission
  in Graph; every plugin repeats the check.

### D — Per-plugin allow-lists

- 🟢 No kernel change.
- 🔴 A different list, key and audit per plugin; no shared membership; one plugin's mistake is
  not visible to the operator.

### E — Free roles with a permission matrix

- 🟢 Most general.
- 🔴 A second role system beside the Conductor's roles, with the mapping problems of ADR-0110
  doubled.

### AD1 — An administrator holds every scope

- 🟢 Matches what an administrator can do today; no page closes on the people who run the
  instance, and no update needs an assignment before they can work.
- 🟢 Honest about the boundary: an administrator can bind any scope to anyone, themselves
  included, so a required self-assignment would be a step, not a barrier.
- 🔴 "Only personnel" never means "not the administrators".

### AD2 — Explicit self-assignment (rejected)

- 🟢 An administrator's access to restricted data becomes a recorded act of its own.
- 🔴 Protects against nobody: the person it would hold back is the one who grants. The record it
  yields is kept by `access_scope.admin_use` without the extra step.
- 🔴 Every update that adds a scope closes a page on its administrators first.

### K1 — Administrator status only in a session (rejected)

- 🟢 The smallest rule: no lookup outside the session gate.
- 🔴 The same person with the same Entra identity would see a page in the browser and be
  refused in the Teams tab, so administrators would bind themselves everywhere: AD2 by another
  route.

### K2 — Entra object id of an active administrator account

- 🟢 One key, issued by the identity provider, that the account row and the Teams token both
  carry (ADR-0300 already joins them on it). No text an operator typed is compared.
- 🟢 Every missing or doubtful part ends in "not an administrator".
- 🔴 Works for Entra accounts only. A local-password administrator is one in the browser alone.

### K3 — Match on e-mail address or sign-in name (rejected)

- 🟢 Would cover local accounts.
- 🔴 The address of a local account is text an administrator typed; nothing verified that its
  holder owns the mailbox. One matching address would turn a tenant member into an
  administrator. ADR-0114 already tells plugins to authorise on `oid`, never on the name.

### K4 — Operator link of a channel account (rejected)

- 🟢 Would cover channels without a verified user token.
- 🔴 The link states that a channel account belongs to an account; the channel, not the kernel,
  attests who is typing, and the turn path keeps a link after its account is disabled
  (ADR-0280, accepted there for personal reach). Administrator reach would then rest on the
  security of a messenger account. Such a person gets a scope by a binding, which is visible
  and revocable on its own.

### U1 — A scoped tool does not run unattended (rejected)

- 🟢 "Everyone the answer reaches holds the scope" would have no exception, and opening it
  later would be additive.
- 🔴 Stops work operators already rely on: a scheduled report or a workflow step over
  restricted data would need a second, unscoped tool beside the scoped one, and plugins would
  then leave the data unscoped altogether, which protects less than a scope with a stated
  exception.
- 🔴 The exception is not hidden from the operator either way: which agents hold a tool is
  their decision, on a surface they already use (ADR-0393).

### U2 — Unattended runs stay with the agent's grant

- 🟢 Schedules, triggers and workflow steps keep working with scoped tools, on the boundary the
  kernel already enforces for every tool.
- 🟢 Every such run leaves a row naming agent, scope and what started it.
- 🔴 The result of such a run is delivered somewhere, often into a conversation, and nothing
  checks who reads it there. The scope holds in a chat and not in the routine set up from that
  chat. Accepted with the grant as the stated boundary.

## More Information

- Builds on: ADR-0052, [0105](0105-one-api-session-gate-and-a-closed-public-path-list.md), 0114
  (routes), 0110 (principal), 0130 (groups), 0016 and 0019 (audience floor), 0050 and 0407
  (declare and grant), [0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (`ctx.accessScopes` is a facade with exactly its contract's members), 0100 (audit), 0300
  (directory people), 0393 (tool grants),
  [0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md)
  (plugin-api versioning).
- Spec `specs/575-scope-and-identity-foundation/spec.md` §6: identity produces principals,
  grants consume them.
- Contract: `middleware/packages/plugin-api/src/accessScopes.ts`,
  `RouteRegisterOptions.scope`, `ToolRegistrationOptions.accessScope`,
  `PluginContext.accessScopes` (plugin-api 1.123.0). Tests:
  `middleware/packages/plugin-api/test/accessScopes.test.ts`,
  `middleware/test/pluginContextAccessScopeRegistration.test.ts`.
- This change lands the record and the contract. The scope catalogue, bindings, the caller on
  the request, the route and tool checks, the group source for the audience floor and the audit
  actions follow in the kernel change; where bindings are stored is that change's choice, as
  long as points 2 to 4 hold. The operator UI and the plugins follow after it.
- A tool's scope is stated at registration and not per `capabilities[]` entry in the manifest:
  a second place for the same fact needs a conflict rule, and a mistyped tool id there would
  leave a tool unscoped without an error.
