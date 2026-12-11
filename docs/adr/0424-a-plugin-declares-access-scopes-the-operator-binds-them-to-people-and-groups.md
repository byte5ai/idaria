# 0424 — A plugin declares access scopes; the operator binds them to people and groups, and the kernel checks them at routes and tool calls

## Status

Accepted — superseded in part by [ADR-0463](0463-a-named-set-of-people-is-a-group-in-code.md) (in code the principal kind is `group`, written `group:<key>`; its people are `members`)

- **Date:** 2026-12-08
- **Deciders:** owner (decisions of 2026-12-08 on direction, administrators, unattended runs,
  stored results, first delivery and the product term), idaria maintainers
- **Supersedes:** none. Adds to [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md),
  [ADR-0114](0114-teams-sso-route-auth-verified-by-the-kernel.md) and
  [ADR-0019](0019-discretion-as-information-flow-control.md);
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
conversation may do ([ADR-0016](0016-least-privilege-and-the-agent-envelope.md)), and discretion
labels follow information into memory and back out (ADR-0019). Plugin permissions are declared
in the manifest and granted by the operator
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
  readers the kernel cannot establish, a run whose originator is not on record and a kernel
  that does not know scopes all end in a refusal.
- Work nobody watches keeps working where somebody who holds the scope answers for it.
- Existing plugins and existing accounts keep working unchanged.
- It must work without an Entra tenant, and for Teams tabs, where the caller has no account.
- No permission model that nothing enforces (the driver of ADR-0113), and no claim the model
  does not keep: where a scope narrows nothing, this record says so.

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

A scoped tool in an unattended run, one that no person's message started (a schedule, a
trigger, a workflow step, an API key call):

- **U1 — It does not run.**
- **U2 — It runs under the agent's grant alone.**
- **U3 — It runs only when the originator of the run holds the scope.**

The result of a scoped tool after the call (memory, history, summaries, another agent):

- **P1 — It carries the scope as a discretion label, checked again wherever it goes.**
- **P2 — Nothing: the scope checks the live call only.**
- **P3 — It is never written to memory.**

## Decision Outcome

Chosen: **B**, with **AD1**, **K2**, **U3** and **P1** (owner decisions, 2026-12-08). B is the
only model that covers the browser page, the Teams tab and the tool call with one rule, and it
is built from mechanisms the kernel has. K2 is the closed choice among those that keep AD1 true
for one person across surfaces. U3 keeps scheduled work running for people who hold the scope
and closes the way around it that U2 leaves. P1 makes the scope hold for what an agent
remembers, not only for the moment of the call.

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
wildcard covers it: there is no `scope:*`, and `tool:*` does not include it. The scopes of an
API key ([ADR-0101](0101-api-keys-as-second-authentication-method.md)) are a different thing
with the same word: they and their `*` decide what a key may call and never answer an access
scope.

The operator binds a scope to people and groups on the plugin's one consent surface
(`GET|PUT /api/v1/admin/runtime/installed/:id/grants`, revision-checked,
[ADR-0216](0216-operator-config-writes-carry-an-expected-revision.md)). Who bound it comes from
the session. Consent never exceeds the declaration: a scope the installed manifest does not
declare cannot be bound, and a binding whose scope a later version no longer declares is
orphaned and grants nothing. A binding names a person or a group, never an API key and never an
agent.

A scope nobody is bound to admits administrators only (point 4).

### 3. People and groups

- **A group is a Conductor role.** `role:<key>` in a binding is resolved through the holder
  registry of ADR-0130, the one an await and agent availability use. The product calls it a
  *group* (owner decision); the code name stays `role`. A partial lookup confers no membership:
  with a holder source unavailable the answer is "does not hold", never the shrunken list.
  Membership may be read from a snapshot no older than the one availability uses (30 s).
- **A person is named as availability names them**
  ([ADR-0110](0110-principal-is-a-typed-user-or-role.md), `channelUserPrincipal`):
  `user:<e-mail>` where a sign-in provider, the directory or a channel vouches for the address,
  else `user:<channel user kind>:<id>`. The operator binds the same reference they already use
  for availability.

### 4. Administrators hold every scope

An administrator holds every scope of every plugin, bound or not. This is today's reach of an
administrator and stays so. The kernel reports how a scope is held (`binding`, else
`administrator`) and records use that rests on administrator status alone (point 12).

The kernel decides who is an administrator, per kind of caller, by a key it holds itself:

| Caller | Administrator when |
|---|---|
| `session` route | always. Every account is an administrator (ADR-0113), and the session gate has just evaluated the account. |
| `teams-sso` route | the tenant in the verified token is the tenant the instance's Entra sign-in is configured for, **and** `users` holds a row with `provider = 'entra'` and `provider_user_id` equal to the token's `oid`, **and** that account is active and passes the standing check a session of it passes on every request (the allow-list of ADR-0113, read against the account's stored address, not a token claim). |
| A person in a conversation | the turn is a web chat turn and the person is its account ([ADR-0182](0182-web-and-api-turns-carry-an-account-or-key-origin.md), [ADR-0409](0409-a-turns-identity-is-the-kernels.md)); or the person is a Teams participant whose Entra object id meets the same three conditions, with the tenant taken from the activity the Teams channel verified, compared with the sign-in tenant. A configured tenant of a bot is not that tenant. |
| The originator of an unattended run | the originator is on record as an account that is active and passes the standing check now, or as a Teams person who meets the conditions of the row above (point 9). |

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
| A scoped tool in an unattended run | only when the originator of the run is bound or an administrator (point 9). A routine an account created, a workflow an account saved and a key an account owns therefore always pass today. |
| What a scoped tool returned, later | only where every reader of the later answer holds the scope (point 10). |

### 6. Routes

`ctx.routes.register(prefix, router, { auth, scope })`. The stack of ADR-0052 becomes disposed
guard → auth → scope → body parser → router. `scope` is allowed with `session` and `teams-sso`;
with `public` or `custom` the registration throws, because the kernel knows no caller there, and
it throws for a scope the installed manifest does not declare. It also throws together with
`body: 'raw'`: a raw body is read ahead of the kernel's parsers and so ahead of authentication
(ADR-0052), which would buffer the request of a caller the scope check then refuses. A caller without the scope gets
`403 access.scope_required` in the envelope of
[ADR-0104](0104-json-error-envelope-and-terminal-handler.md); the body names no scope and no
group. An `AccessScopeRequiredError` a handler lets escape is mapped to the same answer, not to
a generic `forbidden`.

### 7. The caller of a route

On every plugin route, whatever its auth mode, the kernel first removes a value already at
`req.idariaCaller`. On `session` and `teams-sso` routes, scoped or not, it then states the
caller there (`RouteCaller`: `kind`, `principal`, `administrator`, and the scopes of this plugin
the caller holds, each with how): a frozen value in a property that is neither writable nor
configurable. The person is:

- `session`: `user:<e-mail of the session>`.
- `teams-sso`: the token's `oid` must name an active directory person of the token's tenant
  (ADR-0300); the principal is that person's mail address, or their sign-in name in the
  directory where they have none. A person the directory does not list, or lists as
  deprovisioned, has no principal. Where no directory source is registered for the tenant,
  there is no principal either: the sign-in name in a token is a claim its issuer documents as
  changeable and not meant for authorisation, so no binding is matched against it.

A caller without a principal holds no scope through a binding. They may still be an
administrator, which rests on the `oid` alone (point 4).

A handler that decides more finely than one scope per prefix uses `requireRouteScope(req, id)`
or `routeScopeGuard(id)` from plugin-api, or asks `ctx.accessScopes.routeCallerHolds`, which
reads bindings again for a response that stays open. The kernel recognises the request there by
its own record of it, never by reading `req.idariaCaller` back.

### 8. Tools: one place for the check, and whom a call is for

A tool states the scope it needs where it registers:
`ctx.tools.register(spec, handler, { accessScope })`. The registration throws for a scope the
installed manifest does not declare.

**One place.** The kernel calls the handler of a scoped tool from exactly one function, at the
tool registry, and that function checks the scope first. The registry does not hand such a
handler out. The check therefore does not depend on which caller reached the tool, and a caller
added later cannot be without it. A test pins the callers listed below and fails for one that
reaches a handler another way.

**Whom a call is for** comes from the kernel's own record of the running turn or run
(ADR-0409), never from the plugin or the model:

| The handler is reached from | The call is for | It runs when |
|---|---|---|
| The model's tool loop in a turn a person's message started; the fast lane and a learned plan replaying a tool in that turn; the loopback tool server of the subscription-CLI backend serving that turn | the readers of the conversation | every reader holds the scope |
| A consulted agent's turn, and a helper or sub-agent working for a turn or a run | the readers of the conversation that asked; in an unattended run, the originator of the run that asked | every reader holds the scope, or point 9 |
| A workflow run or a trigger firing that a person's channel message set off ([ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md), [ADR-0020](0020-proactive-agents-with-bounded-triggers.md)): its agent steps, its action steps, its data actions | the readers of the conversation the message arrived in. The run carries a reference to that conversation, not a list: its readers are enumerated again at every call, however long the run has waited | every reader holds the scope; a run without the reference, or whose conversation can no longer be enumerated, is refused |
| A routine run; a trigger firing by time or by an event that is no person's message; a workflow run started by a schedule, a webhook or an operator; a call with an API key, as a chat turn or as a direct tool call on the public tool server | the originator of the unattended run | point 9 |
| `ctx.tools.invoke` or a kernel service calling the tool with none of the above on record: a plugin job, a plugin route, work a turn left running | nobody the kernel can name | never |

The kernel asks per call, so someone who joins a conversation between two calls counts for the
second. A reader the kernel cannot resolve, an unreadable roster and a partial membership
lookup are refusals. So is a conversation whose readers cannot be enumerated because the
operator switched the audience floor off: that switch does not switch scopes off.

The agent's grant still decides whether an agent has the tool at all (ADR-0393). The scope is a
second condition, never a replacement.

A refusal reaches the model as the tool's result, in a fixed sentence of the kernel that names
no person, no group and no scope; the handler is not called.

`ctx.accessScopes.turnAudienceHolds(id)` gives a tool that serves data of more than one scope
the same answer per call: `held` by the readers, `held` by the originator of an unattended run,
or `refused` with a reason.

### 9. Unattended runs

An *unattended run* is work no person's message started, so nobody reads its answer when the
tool runs. This is wider than the `unattended` turn flag of
[ADR-0242](0242-unattended-turns-for-routines-and-triggers.md), which marks routine and trigger
turns so that they ask no questions; that flag is not the test here. The kernel states the kind
and the originator from its own record at the entry point that starts the work:

| Kind | Started by | Originator |
|---|---|---|
| `schedule` | the routine runner, in the web chat and on every channel alike | the person on record as the routine's creator ([ADR-0206](0206-unattended-mcp-callers-get-typed-outcomes-and-start-no-interaction.md)) |
| `trigger` | the trigger executor, for a firing by time or by an event that is no person's message | the person in whose turn the agent created the trigger |
| `workflow` | the Conductor, for a run no person's channel message set off | the account that saved the workflow version that runs |
| `api_key` | the public API channel and the public tool server | the account that owns the key |

A scoped tool runs in an unattended run only when the originator holds the scope now: through a
binding or as an administrator, by the rules of points 3 and 4, asked at every run. An
originator who lost the scope, whose account is disabled or whom the directory lists as
deprovisioned no longer carries the run. A run whose originator is not on record or cannot be
resolved holds no scope. A plugin cannot declare a run unattended or name its originator.

The originator answers for one destination only: the one they fixed when they created the
routine or trigger or saved the workflow (the chat a routine delivers into, the context a
trigger is bound to, a recipient written into the workflow's definition), and for an API key
the answer to the call itself. The run's delivery there is not checked against its readers,
and what is delivered carries the scope's label, so a later turn that takes it up is checked
against its own readers. Every other way out of the run is checked like any egress of point
10: a recipient computed while the run is under way (from an event, a webhook payload, a
model's choice), a message or mail a tool sends, a card of a human step, a contribution to
another agent, a write to another system. The originator's holding does not cover a
destination the originator never chose.

Unattended is a kind of run, not a failure. Work a person's message started whose readers the
kernel cannot establish is not unattended; it is refused (point 8).

### 10. What a scoped tool returned keeps its scope

The result of a scoped tool carries the scope as a discretion label (ADR-0019). The label
travels as labels do, into every store derived from the result: the turn's label set, memory
entries, history, summaries, process memory, what the knowledge graph captures from the turn,
the state and step outputs of a workflow run, the sources of a canvas and their refresh, the
delivery context of a routine, turn records.

At every later egress the kernel asks again, as it does for a field classification today:

- an answer or a post to people, a message or mail a tool sends, a card: every recipient holds
  the scope (points 3 and 4);
- a contribution to another agent: the readers that agent answers to hold it;
- a tool call that leaves the kernel, in a turn or run whose label set holds the scope: an
  egress whatever the tool does, because a read sends its input out as a write sends its
  payload. Every plugin tool and every MCP tool counts as leaving; the kernel does not judge
  what a tool is for. The label set is the turn's (ADR-0019); the kernel does not search the
  input for the data. Such a call passes in two cases only:
  - *back into the scope's own system:* the tool belongs to the plugin that declared the scope
    and is itself registered with that same scope. By that registration the plugin states that
    the tool works inside its own backend, on data of that scope. A tool registered with
    another scope of the same plugin, or with none, is not covered.
  - *a system with a declared readership:* the operator declared who reads that system, and
    those readers hold the scope (the rule of ADR-0019 for restricted data). A system with no
    declaration gets none.

  Neither case covers delivery to people. A tool that sends to a person or an address, the
  declaring plugin's own included, sends through the kernel's send services, where the
  recipients are checked as in the first bullet. A scoped tool does not deliver by means of its
  own; a handler that does is plugin code ignoring its declaration (the limit of ADR-0411).

Recipients the kernel cannot enumerate are a refusal. An egress that fails is refused whole or
built again from what its recipients may see, never trimmed afterwards. The one egress not
asked is the delivery of an unattended run to the destination its originator fixed (point 9).

A label outlives its declaration. When a later version of the plugin no longer declares the
scope, or the plugin is removed, the label is never dropped: nobody can be bound to it any
more, so what carries it reaches administrators only.

What this does not reach:

- The channel's own message history. A person added to a Teams conversation later reads the old
  messages there; the kernel does not hold them.
- Administrators. They hold every scope (point 4), and the operator's views of turns, runs and
  memory are theirs.
- What a plugin keeps in its own storage, and anything written before its plugin declared the
  scope: neither carries a label.

### 11. A kernel that does not know scopes

An option the kernel ignored would leave a route or a tool open while its plugin believes it
restricted. Three things prevent that:

- `ctx.accessScopes` exists only on a kernel that enforces all of points 6 to 10, routes and
  tools alike, for a plugin that declares a scope. A plugin registers a scoped route or tool
  only when it is present. There is one feature test, not one per part.
- `requireRouteScope` and `routeScopeGuard` refuse when the host stated no caller.
- `compat.core` is a range over plugin-api versions
  ([ADR-0049](0049-plugin-api-semver-snapshot-and-compat-core.md),
  [ADR-0405](0405-sdk-packages-are-published-to-npm-plugins-run-against-the-hosts-copy.md)). A
  plugin that uses scopes raises its floor to the plugin-api version of the first kernel that
  publishes `ctx.accessScopes`, a later minor than 1.126.0.

The contract (plugin-api 1.126.0) lands before the enforcement, and the enforcement lands in
parts: routes first, tools after. A kernel refuses the registration whose check it does not
have yet, so the activation fails where an operator sees it
(`platform/accessScopeRegistration.ts`). A kernel with the route check and without the tool
check therefore enforces a scoped route, still refuses a scoped tool, and publishes no
`ctx.accessScopes`: a plugin that follows the feature test registers neither there. A floor of
`>=1.126.0` is safe as well: a plugin does not activate where its scoped route or tool would
go unchecked.

### 12. Audit and logs

`access_scope.grant` and `access_scope.revoke` join `AuditAction`, with plugin, scope and
principal in `before`/`after` and the session's account as actor
([ADR-0100](0100-admin-audit-trail-one-actor-rule.md)).

`access_scope.admin_use` records that an administrator's access rested on their status alone:
one row per account, scope and UTC day, with the account as actor and the surface (`route` or
`tool`) in `after`. The kernel keeps the "already written today" set in memory, so a restart may
write a second row for a day. The write is best-effort and loud, as ADR-0100 has it where the
row is not the guarantee: the administrator's reach does not depend on it. Use covered by a
binding writes no row.

`access_scope.unattended_use` records that a scoped tool ran in an unattended run: one row per
run and scope, with the agent, the plugin, the scope, the tool, the kind of run with the id of
the routine, trigger, workflow run or key, the originator and how they hold the scope in
`after`, and the kernel as actor (`system:access-scope`); no person acted. Here the row is the
guarantee in the sense of ADR-0100, because nobody is present to notice the run: it is written
first, and when it cannot be written (no audit store, a failed write) the call is refused. A
run every five minutes writes a row every five minutes.

A refusal is one line in the server log with the plugin, the scope, the reason and a reference
to the account or principal concerned. It carries no tool input and no content, and nothing of
it goes into a response or a tool result.

### 13. What the UI may show, and what does not change

`GET /api/v1/ui/navigation` omits entries whose route needs a scope the caller lacks, and
`GET /api/v1/auth/me` lists the caller's scopes. Both are convenience; the route check is the
boundary.

`users.role` stays `'admin'`. This record adds no account role.

### Consequences

- 🟢 **Good:** "Only these people" becomes a manifest entry and an operator choice. No plugin
  validates identities or keeps lists.
- 🟢 **Good:** The accepted reach of ADR-0114 (every tenant member) can be narrowed per route
  without Entra configuration or handler code.
- 🟢 **Good:** A tool that reads restricted data does not answer into a conversation where
  someone present may not see it, whichever way the tool was reached, and what it returned is
  checked again where an agent brings it up later.
- 🟢 **Good:** Someone who does not hold a scope cannot get its data by having an agent
  schedule the question for them.
- 🟢 **Good:** Additive. A plugin without scopes and a kernel without bindings behave as before,
  and an update that adds a scope never locks an administrator out.
- 🔴 **Bad (accepted, owner decision):** "Only these people" always includes every
  administrator. A scope separates people who are not administrators; it does not constrain an
  administrator, and `access_scope.admin_use` is a record, not a control.
- 🔴 **Bad (accepted):** On `session` routes a scope narrows nothing today (point 5). A browser
  page with restricted data is open to every account until accounts without administrator
  rights exist. For the same reason every routine an account created, every workflow and every
  API key holds every scope today.
- 🔴 **Bad (accepted):** An unattended run delivers to the destination its originator fixed
  without a check of the readers there. A holder who schedules a report into a mixed
  conversation has disclosed it there; the scope does not stop a holder, and the kernel records
  the run. Every other way out of the run is checked.
- 🔴 **Bad:** Once a turn or run holds a scoped result, it can call out of the kernel only
  into tools registered with that same scope and into systems whose declared readership holds
  it. A web search, another plugin's lookup and a tool of the same plugin under another scope
  are refused in that turn, because their input could carry the data out. Agents will have to
  be told to look things up in a different order, or in a separate turn.
- 🔴 **Bad (accepted):** A scope protects against callers, not against plugin code. A plugin
  runs in the kernel process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)),
  can ignore its own declaration and can keep results in storage of its own. The write-back
  case of point 10 rests on exactly that trust: on the plugin keeping its word that a scoped
  tool works inside its own backend, and on that backend being readable only by people who
  hold the scope. It is to be decided again when the trust of ADR-0411 ends, which is when the
  hub opens to third parties.
- 🔴 **Bad (accepted):** The channel's own history is outside the kernel (point 10).
- 🔴 **Bad:** A conversation that once took up a scoped result is refused later answers built
  on it as soon as someone without the scope is present. That is the rule working; it will read
  as the agent "forgetting" in mixed rooms.
- 🔴 **Bad:** A routine, trigger or workflow whose originator the kernel did not record, and an
  API key without an owner, cannot use a scoped tool. On an instance without an audit store no
  unattended run can.
- 🔴 **Bad:** Without a directory source for the tenant, a Teams tab caller has no principal,
  so a scoped `teams-sso` route admits administrators only.
- 🔴 **Bad:** A binding follows the address. When an address passes to another person, the
  binding does too until the operator removes it; deprovisioning (ADR-0300) ends the person's
  reach on `teams-sso` routes and as an originator, not the binding.
- 🔴 **Bad:** A person known under two principals (a mail address and a channel id, or two
  sign-in providers, ADR-0113) needs two bindings or a group that holds both.
- 🔴 **Bad:** After an update that adds a scope to a `teams-sso` route, the page is closed to
  everyone but administrators until the operator binds the scope.
- 🔴 **Bad:** A removed group member keeps access for as long as the membership snapshot lives.
- ⚪ **Neutral:** Follow-ups with their own records: Entra groups as a holder source for groups;
  accounts without administrator rights (which makes point 5's first row narrow); read-access
  audit beyond `admin_use` and `unattended_use`.

## Pros and Cons of the Options

### A — Fixed account roles

- 🟢 Gives least privilege among operators, the gap ADR-0113 names.
- 🔴 Does not express a business restriction such as "personnel only", and does nothing for
  Teams tab callers, who have no account.
- 🔴 Every admin route assumes "session means administrator"; all of them must be found and
  classified first.

### B — Declared scopes bound by the operator

- 🟢 Covers session routes, Teams tabs and tools with one rule; reuses groups, the audience
  floor, discretion labels and the consent surface.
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

- 🟢 The smallest rule, and opening it later would be additive.
- 🔴 Stops work operators rely on: a scheduled report or a workflow step over restricted data
  would need a second, unscoped tool beside the scoped one, and plugins would then leave the
  data unscoped altogether.

### U2 — Unattended runs stay with the agent's grant (rejected)

- 🟢 Schedules, triggers and workflow steps keep working with no further rule.
- 🔴 It is a way around the scope for exactly the people it should exclude: someone who does
  not hold the scope has the agent set up a routine for the question and gets the result
  delivered. A record of the run afterwards prevents nothing.

### U3 — The originator of the run must hold the scope

- 🟢 Scheduled and triggered work keeps running for people who hold the scope, and only for
  them. The way around that U2 leaves is closed.
- 🟢 The kernel already records who created a routine and acts as them elsewhere (ADR-0206).
- 🔴 The originator must be on record for every kind of run, and a run stops when its
  originator leaves or loses the scope.
- 🔴 The delivery to the destination the originator fixed is not checked against its readers.

### P1 — The result carries the scope as a label

- 🟢 The scope holds for what an agent remembers and passes on, with the mechanism that already
  does this for field classifications (ADR-0019). No second store, no new concept.
- 🔴 More refusals in mixed conversations, which need explaining.
- 🔴 Does not reach the channel's own history or a plugin's own storage.

### P2 — The scope checks the live call only (rejected)

- 🟢 Nothing to build.
- 🔴 The honest description would be "a scope protects the lookup, not the knowledge": the
  result is recalled from memory or a summary into a conversation with people who do not hold
  the scope. For personnel data that is the gap an operator does not expect.

### P3 — Results of scoped tools are never written to memory (rejected)

- 🟢 Simpler than labels.
- 🔴 The agent forgets what holders asked it, also among holders, and history and summaries of
  the same conversation still carry the result to whoever joins.

## More Information

- Builds on: ADR-0052, [0105](0105-one-api-session-gate-and-a-closed-public-path-list.md), 0114
  (routes), 0110 (principal), 0130 (groups), 0016 and 0019 (audience floor, labels), 0050 and
  0407 (declare and grant), [0408](0408-plugin-facing-kernel-services-are-contract-facades.md)
  (`ctx.accessScopes` is a facade with exactly its contract's members), 0100 (audit), 0300
  (directory people), 0393 (tool grants), 0409 (whose turn it is), 0405 (plugin-api versioning),
  0206 and 0242 (routines and unattended turns), 0020 and 0028 (triggers and channel-started
  workflows).
- Spec `specs/575-scope-and-identity-foundation/spec.md` §6: identity produces principals,
  grants consume them.
- Contract: `middleware/packages/plugin-api/src/accessScopes.ts`,
  `RouteRegisterOptions.scope`, `ToolRegistrationOptions.accessScope`,
  `PluginContext.accessScopes` (plugin-api 1.126.0). Tests:
  `middleware/packages/plugin-api/test/accessScopes.test.ts`,
  `middleware/test/pluginContextAccessScopeRegistration.test.ts`.
- This change lands the record and the contract. The kernel follows in two changes: first the
  scope catalogue, bindings, groups, the caller on the request, the route check and the audit
  actions; then the one call site for scoped handlers, originators of unattended runs, the
  label on results and the answers of `ctx.accessScopes`. Where bindings are stored is the
  first change's choice, as long as points 2 to 4 hold. The operator UI and the plugins follow;
  no plugin registers a scoped tool before points 8 to 10 are enforced.
- A tool's scope is stated at registration and not per `capabilities[]` entry in the manifest:
  a second place for the same fact needs a conflict rule, and a mistyped tool id there would
  leave a tool unscoped without an error.
