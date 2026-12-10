# 0449 — Kernel code reads a request's identity from the kernel's record, and routes behind the session gate run only with it

## Status

Accepted

- **Date:** 2026-12-09
- **Deciders:** Owner (byte5), kernel maintainers
- **Supersedes:** none. Applies the module-private records of
  [ADR-0442](0442-kernel-turn-state-is-module-private-and-unattended-work-is-the-kernels-mark.md)
  and the source rule of
  [ADR-0447](0447-only-holders-the-kernel-built-write-kernel-turn-state.md) (rule 5) to HTTP
  requests.

## Context and Problem Statement

The kernel's gates verify a credential: the session cookie, a Teams SSO token, an API key. Until
now they wrote the result on the request object (`req.session`, `req.teamsSsoUser`,
`req.apiKey`), and about fifty kernel modules read it from there. The request object is shared
with every handler that sees the request, including those of plugins and channels.

ADR-0409, ADR-0442 and ADR-0447 already decided for agent turns that a kernel decision reads
only what kernel code stated. ADR-0424 did the same for the caller of a plugin route
(`req.idariaCaller` is a view of a kernel record). For the identity of an HTTP request no record
says where a handler takes it from, or what a route behind the gate does without one.

Where does kernel code read who a request comes from, and what runs when nobody was verified?

## Decision Drivers

- One source for one fact. Identity is what a gate verified, not what an object carries.
- Fail closed: a route that needs a signed-in person must not depend on its position in the
  middleware chain alone.
- A new route must get the rule without its author knowing about it.
- No published plugin may break. Plugins read `req.session` and `req.teamsSsoUser`.
- Plugins run in the kernel's process (ADR-0411). This is a control, not isolation.

## Considered Options

- **A — A kernel record per request,** read by kernel code, with read-only views for plugins and
  a rule for everything mounted behind the gate.
- **B — Fixed properties only:** keep reading the request, but make the properties read-only.
- **C — A check in every router:** each router asks for the session itself.
- **D — Status quo.**

## Decision Outcome

Chosen option: **A**. B still reads a field of a shared object and says nothing about a missing
identity. C depends on every author of about a hundred mounts.

1. **The gates state, kernel code reads the record.** `src/auth/requestIdentity.ts` keeps
   module-private records beside the request object. Kernel code reads `sessionOf(req)` and
   `teamsSsoUserOf(req)`. A field of the request is not a source, and `Request` has no typed
   `session` or `teamsSsoUser` in the kernel. Nothing the caller sends names a user: a web chat
   turn takes its user from the session, and the `x-user-id` header is no longer read. No record
   means nobody; there is no fallback.
2. **The writer is a one-time boot handle** (ADR-0442). `src/index.ts` takes it when it loads and
   hands it to the session gates and the Teams SSO gate only. The stated value is a frozen copy. A
   gate withdraws the record before it checks, so a refused request has none. Kernel code that
   reads a withdrawn record gets an error, not "nobody": work that started for a person does not
   go on without one. Only the audit trail still reads it (`lastSessionOf`), so the row of finished
   work names the person it was done for.
3. **What is mounted behind the session gate runs only with a verified session.** For every mount
   call on the kernel's app that lists `requireAuth` (`app.use`, `app.route` and the method calls
   built on it), the handlers after it are run only for a
   request with a record (`src/auth/signedInMounts.ts`). Without one they are skipped and the
   request moves on, so a public path still reaches its own route. The rule is applied once to the
   app, before the first mount.
4. **A route that serves a public path is not behind the gate.** The two OAuth callbacks are
   routers of their own. A router that sits behind the gate on a public path and checks its
   caller itself says so with `selfAuthenticated` (the public MCP endpoint).
5. **Plugin routes follow the same rule.** A `session` or `teams-sso` entry of the plugin route
   registry answers 401 without the record of that caller. The access scope check, the body parser
   and the plugin's router run from inside that check, not as steps after it. A router that brings
   its own session check is built the same way (API key administration, public MCP bindings).
6. **Plugins keep their fields as views.** `req.session` and `req.teamsSsoUser` read the records.
   They are set when a request enters the app, cannot be assigned or redefined, and return a
   frozen value. A request that does not take them is not served.
7. **An API key principal counts for the store that verified it.** Routes read
   `apiKeyPrincipalOf(req, apiKeys)` of `@idaria/api-key-auth`. `req.apiKey` stays for reading,
   but decides nothing.
8. **`req.next` ends a request.** Express keeps the current `next` there for `res.sendFile`. An
   error is passed on; a call without an error is a 404. A handler continues a request with the
   `next` it was called with.

### Consequences

- 🟢 **Good:** kernel code has one source for a request's identity, and the compiler rejects the
  old one.
- 🟢 **Good:** a new `app.use(path, requireAuth, router)` follows rule 3 without extra code.
- 🟢 **Good:** no change for published plugins. A search of the `idaria-*` repositories found
  readers of the two fields and no code that assigns them outside tests.
- 🔴 **Bad:** a plugin that assigns `req.session` itself, for example through a session library of
  its own, gets a `TypeError`. It has to use another name.
- 🔴 **Bad:** an HTTP client that named its user with `x-user-id` now has turns without a user
  unless its session carries one. No client in the `byte5ai` repositories sends the header.
- 🔴 **Bad:** the mount rule wraps the app's mount methods. The effect is not visible at the mount
  itself; the module comment and this record explain it.
- ⚪ **Neutral:** tests that stand in for a gate state the caller with
  `test/_helpers/requestIdentity.ts`.
- ⚪ **Neutral:** code in the kernel's process can still patch the runtime it shares. ADR-0411 and
  its review trigger stand.

## Pros and Cons of the Options

### A — A kernel record per request

- 🟢 The same pattern as turn state (ADR-0442) and the route caller (ADR-0424).
- 🟢 A missing identity has a defined result.
- 🔴 Touches every reader once.

### B — Fixed properties only

- 🟢 Small change.
- 🔴 Kernel code keeps reading a shared object, and a missing identity stays each route's matter.

### C — A check in every router

- 🟢 Visible where it applies.
- 🔴 Easy to forget, and nothing fails when it is.

### D — Status quo

- 🟢 No work.
- 🔴 Contradicts the source rule the kernel applies everywhere else.

## More Information

- Related: [ADR-0052](0052-plugin-routes-auth-modes-and-public-path-grants.md) (auth modes of plugin
  routes), [ADR-0146](0146-web-chat-is-a-kernel-route-with-ndjson-and-pinned-sessions.md) (its rule
  "identity is the session's" now holds for the turn's user as well), [ADR-0101](0101-api-keys-as-second-authentication-method.md) (API keys),
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md),
  [ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md),
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md).
- Code: `middleware/src/auth/requestIdentity.ts`, `middleware/src/auth/signedInMounts.ts`,
  `middleware/src/http/kernelAppStandIn.ts`, `middleware/src/platform/pluginRouteRegistry.ts`,
  `middleware/src/routes/chat.ts`,
  `middleware/packages/harness-api-key-auth/src/requireApiKey.ts`.
- Tests: `middleware/test/auth/requestIdentity.test.ts`.
