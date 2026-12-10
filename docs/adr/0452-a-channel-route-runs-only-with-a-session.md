# 0452 — A channel route runs only with a session, unless its path is the kernel's or the operator's to open

## Status

Proposed

- **Date:** 2026-12-10
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** in part, two records.
  [ADR-0135](0135-channel-plugin-contract-and-channel-type-ownership.md): the consequence that
  `registerRouter` applies no authentication of its own.
  [ADR-0105](0105-one-api-session-gate-and-a-closed-public-path-list.md): the note that channel
  routes remain a separate mechanism that authenticates itself by contract.
  Both decisions stand otherwise.

## Context and Problem Statement

A channel plugin can mount HTTP routes in two ways. `ctx.routes.register` goes through the plugin
route registry: session by default, and a path without a session only beneath a prefix the
plugin declared, owns alone and the operator granted
([ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md)).
[ADR-0449](0449-kernel-code-reads-a-requests-identity-from-the-kernels-record.md) made the
session part of the route itself there. `core.registerRoute` and `core.registerRouter` of the
channel contract (ADR-0135) do neither. Such a route is behind the session gate only by its
position under `/api`, and outside `/api` it is served to anyone, with no declaration and no
grant.

So the same plugin gets two answers to "who may call this route", and the weaker one needs no
decision by anyone. What does a route of the channel registry need before it runs?

## Decision Drivers

- A new route is protected without its author knowing a rule (ADR-0105, ADR-0449).
- A path without a session is visible in one place: the kernel's list or the operator's grants.
- No published channel plugin may stop working with a kernel update.
- One rule for both registries; the session check is part of the route, not of its position.
- Plugins run in the kernel's process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).
  This is a control, not isolation.

## Considered Options

- **A — Session only, at once.** Every channel route needs a session; no exception.
- **B — Session by rule, closed kernel exceptions, the old calls deprecated.**
- **C — An `auth` option on the old calls,** default unchanged.
- **D — Documentation only,** admin routes belong on `ctx.routes`.
- **E — Remove the old calls now.**

## Decision Outcome

Chosen option: **B**. A and E stop published plugins whose platform sends no session. C and D
leave the default open, and an option is ignored by a kernel that does not know it.

1. **The rule.** A route or router registered through `core.registerRoute` or
   `core.registerRouter` runs only for a request with the kernel's record of a verified session
   (ADR-0449). A record a kernel gate already stated for the request, for example the blanket
   `/api` gate, counts as it stands. Otherwise the mount runs the kernel's session gate without
   the public-path short-circuit (`createSessionGate`), the one the plugin route registry uses.
   The registry resolves it at registration; without it the registration is refused, so no
   channel route is mounted unchecked. The kernel composes the check into each mount, and the
   plugin's handler is called from inside it, as in rule 5 of ADR-0449. The rule therefore holds
   inside and outside `/api`, wherever the mount sits in the chain. Without the record the
   answer is the gate's refusal: 401 when the request carries no session. One check gives one
   answer: a gate that continues twice serves once.
2. **The kernel's public paths stay.** A request on a path of the closed list
   (`auth/publicPaths.ts`) reaches the channel route as before. Two things must be on the list:
   the URL the request arrived with (`req.originalUrl`, what `requireAuth` matches) and the path
   the mount serves now (`req.baseUrl + req.path`). A request that a handler before the mount
   rewrote is therefore not served as the public path it arrived on. Each entry of the list is
   a route that authenticates itself and is reviewed as such (ADR-0105).
3. **A closed transition list.** Registrations outside `/api` that published plugins serve
   without a session today are named in one kernel-owned list
   (`channels/channelRouteTransition.ts`). An entry matches the registration, not the request
   URL: the channel (plugin id) whose registration it is, the kind of call (route or router),
   the exact path or prefix, and the methods `GET` and `HEAD`. Another channel that registers
   the same path gets no exception. Each entry names the plugin release that moves it. The
   list only shrinks, and a test pins it. Today it holds two entries, both read-only and
   outside `/api`: a download path whose links are signed, and a discovery document a client
   reads before sign-in.
   The kernel binds these registrations to the registering plugin: the channel registry hands
   each channel a core API bound to its plugin id (`channels/scopedCoreApi.ts`). A channel
   registers routes, routers and WebSocket endpoints only under its own plugin id; a call that
   states another id is refused and logged for the security audit, not rewritten. A transition
   entry therefore applies to its owner only, and no channel registers or rebinds a mount
   under another channel's id.
4. **Everything else without a session goes through `ctx.routes`.** Declared prefix, exclusive
   ownership, operator grant, `custom`, `public` or `teams-sso` (ADR-0052,
   [ADR-0114](0114-teams-sso-route-auth-verified-by-the-kernel.md)). A channel plugin has had
   this surface since the public-path claim for channels.
5. **The old calls are deprecated.** `registerRoute` and `registerRouter` are marked
   `@deprecated` in `@idaria/channel-sdk` 0.4.1. New channel code registers through
   `ctx.routes`. The calls and the transition list leave with the next major of `channel-sdk`.
6. **Order per mount:** active flag (503, neutral text) → caller cleared
   ([ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md))
   → listed path, or a session record a kernel gate stated, or the session check → handler.

### Consequences

- 🟢 **Good:** an admin route of a channel is behind the session whichever call registered it.
- 🟢 **Good:** no channel route outside `/api` is open without a line in a list.
- 🟢 **Good:** published channel plugins keep working unchanged.
- 🔴 **Bad:** the transition list is a surface no operator granted, until it is empty.
- 🔴 **Bad:** a route on a kernel public path still authenticates itself; the kernel cannot
  check that. The public path list is not bound to an owner: a channel route that serves such
  a path is served without a session as before, which is no change from the blanket gate.
- 🔴 **Bad:** a kernel older than this record does not apply the rule. A plugin that needs the
  session there registers through `ctx.routes`.
- 🔴 **Bad:** a channel router mounted on a broad prefix now answers 401 for a request without
  a session, where it used to pass a request it did not handle on to later routes. Behind the
  blanket `/api` gate that changes nothing.
- ⚪ **Neutral:** a request with a session a kernel gate already verified is not verified
  again; outside `/api` the mount verifies it.
- ⚪ **Neutral:** follow-up releases move the remaining routes to `ctx.routes`.
- ⚪ **Neutral:** code in the kernel's process can still patch the runtime (ADR-0411).

## Pros and Cons of the Options

### A — Session only, at once

- 🟢 One rule, no list.
- 🔴 Webhooks and signed links of published plugins stop with the kernel update.

### B — Session by rule, closed kernel exceptions

- 🟢 Protected by default, nothing published breaks, the end state is named.
- 🔴 Two lists to keep until the old calls are gone.

### C — An `auth` option on the old calls

- 🟢 Additive, small.
- 🔴 The author has to know it, and an older kernel ignores the argument without an error.

### D — Documentation only

- 🟢 No kernel change.
- 🔴 Nothing fails when the rule is forgotten.

### E — Remove the old calls now

- 🟢 One registry.
- 🔴 A breaking SDK major, and every channel with a webhook needs a release and a new grant.

## More Information

- Related: ADR-0052, ADR-0105, ADR-0114, ADR-0135,
  [ADR-0136](0136-channel-websockets-authenticate-before-the-handshake.md) (channel sockets
  already authenticate before the handshake), ADR-0411, ADR-0424,
  [ADR-0446](0446-plugin-facing-services-bind-to-the-caller.md), ADR-0449.
- Code: `middleware/src/channels/routeRegistry.ts`,
  `middleware/src/channels/channelRouteTransition.ts`,
  `middleware/src/channels/scopedCoreApi.ts`, `middleware/src/channels/coreApi.ts`,
  `middleware/src/auth/publicPaths.ts`, `middleware/src/auth/requireAuth.ts`,
  `middleware/src/platform/pluginRouteRegistry.ts`,
  `middleware/packages/harness-channel-sdk/src/coreApi.ts`.
- Tests: `middleware/test/channels/channelRouteSession.test.ts` — a channel route without a
  session answers 401; a listed path reaches its handler; the transition list is pinned.
  `middleware/test/channels/channelRouteOwnId.test.ts` — a registration under another
  channel's id is refused.
