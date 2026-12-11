# 0052 — Every route needs a session unless the kernel's closed list or an administrator's grant opens its path

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code); channel routes: Owner
  (byte5) and kernel maintainers, 2026-12-10
- **Replaces:** per-router authentication, plugin routers outside `/api` without a gate, a static
  `/p/<plugin>` exemption, and channel routes that authenticate themselves by contract

## Context

Incidents shaped this: chat inference was reachable anonymously, a configuration flag turned
destructive dev sweeps into an anonymous surface, a static plugin exemption let an HR plugin's
absences page answer anyone, and channel routes outside `/api` were served to anyone without
declaration or grant. The session gate runs before routing and sees only a URL, so an exemption
says "no session needed" but not "and only this plugin answers". Yet webhooks, signed links and
Teams tabs must be public. Where is authentication decided, and who may open a path?

## Considered Options

- **A — One blanket gate on `/api`, a closed kernel-owned exemption list, a kernel-composed session
  check in every plugin route, and public reach only through a declared, exclusively owned,
  administrator-granted prefix on a terminating mount.**
- **B — A dynamic exemption list plugins or configuration extend:** lost; it grants a URL, not a
  router, so whoever is mounted behind an unhandled subpath answers without a session.
- **C — An `auth: 'none'` route option:** lost; a plugin declares itself out of authentication.
- **D — Per-router or plugin-owned authentication:** the state before; one forgotten guard is an
  anonymous route.
- For channel routes: session only at once, or removing the old calls now (lost: published
  webhooks and signed links stop, a breaking SDK major); an `auth` option on the old calls (lost:
  authors must know it, older kernels ignore it); documentation only (lost: nothing fails);
  **session by rule with a closed, shrinking kernel transition list, old calls deprecated**
  (chosen).

## Decision

Chosen option: **A**, because a new route is authenticated without its author knowing a rule,
every unauthenticated surface is visible in one place, and every failure ends in more
authentication.

Every `/api` request passes one session gate. Its exemptions are a closed kernel list of
self-authenticating routes that nothing extends. A plugin route registered
through `ctx.routes` uses `session` by default, composed by the kernel into the route,
inside and outside `/api`. `public`, `custom` (the plugin asserts its check) and `teams-sso`
work only beneath a prefix the plugin declared, owns alone and the administrator granted; there is no
`none`. The granted mount terminates: an unhandled subpath answers 404 and never reaches another
router. Channel routes registered through the older channel calls run only with a session,
except on a kernel-listed path or a transition-list entry bound to the registering channel; those
calls are deprecated.

## Consequences

- 🟢 **Good:** What is reachable without a session is in two lists and the grants.
- 🔴 **Bad (accepted residual):** A raw-body route buffers up to its limit (512 KB default) for an
  anonymous caller before authentication.
- 🔴 **Bad (accepted residual):** `custom`, and a route on a kernel public path, authenticate
  themselves; the kernel cannot check it. The public-path list is not bound to an owner.
- 🔴 **Bad (accepted residual):** Express cannot remove a router; a deactivated route stays a
  404 pass-through.
- 🔴 **Bad (accepted residual):** Public-path grants need a database; without one consent answers
  503 and nothing plugin-owned is public.
- 🔴 **Bad (accepted residual):** A same-origin plugin UI rides the administrator's cookie and can reach
  administration routes; the accepted iframe trust model, not a manifest claim.
- 🔴 **Bad (accepted residual):** A self-authenticating route under `/api` is 401 until
  kernel-listed; paths outside `/api` are outside the blanket gate; each mount states its own.
- 🔴 **Bad (accepted residual):** The channel transition list is surface no administrator granted,
  until it is empty; a kernel older than the channel rule does not apply it.
- 🔴 **Bad (accepted residual):** A broad-prefix channel router answers 401 where it passed
  unhandled requests on.

## Rules

The rules that implement this decision: [AUT-5](../areas/auth.md#aut-5),
[AUT-49](../areas/auth-access.md#aut-49), [CHN-6](../areas/channels.md#chn-6),
[PLG-42](../areas/plugin-platform-access.md#plg-42),
[PLG-45](../areas/plugin-platform-access.md#plg-45),
[PLG-46](../areas/plugin-platform-access.md#plg-46),
[PLG-47](../areas/plugin-platform-access.md#plg-47),
[PLG-48](../areas/plugin-platform-access.md#plg-48).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
