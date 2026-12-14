# 0424 — Plugins declare access scopes, administrators bind them to people and groups, the kernel checks them

- **Date:** 2026-12-08
- **Deciders:** owner (decisions of 2026-12-08), idaria maintainers
- **Replaces:** narrowing Teams tabs in Entra or handler code (ADR 0114)

## Context

A plugin route knows a signed-in account, always an administrator
([ADR-0113](0113-sign-in-providers-behind-one-contract-and-a-single-admin-role.md)), or a tenant
member on a `teams-sso` route; neither says what the person may see; a tool cannot ask who its
answer reaches ([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)). How does a plugin
restrict a route or tool to some people without a second role system or per-plugin lists?

## Considered Options

- **A — Fixed account roles:** lost: no "personnel only", nothing for Teams tabs.
- **B — Scopes declared in the manifest, bound by the administrator, checked by the kernel.**
- **C — Entra groups checked by the plugin:** lost: fails without Entra.
- **D — Per-plugin allow-lists:** lost: no shared membership.
- **E — Free roles with a permission matrix:** lost: a second role system.
- **AD2 — Administrators bind scopes to themselves:** lost: holds back only the granter.
- **K1 — Administrator only in a browser session:** lost: refused in the Teams tab.
- **K3 — Match administrators by e-mail or sign-in name:** lost: typed, unverified text.
- **K4 — Administrator via a linked channel account:** lost: rests on messenger security.
- **U1 — Scoped tools never run unattended:** lost: plugins would leave data unscoped.
- **U2 — Unattended runs use the agent's grant:** lost: a non-holder schedules the question.
- **P2 — Check only the live call:** lost: results resurface from memory.
- **P3 — Keep scoped results out of memory:** lost: history and summaries carry them.
- **Scope per capability entry:** lost: two places for one fact.

## Decision

Chosen: **B** with **AD1** (administrators hold every scope), **K2** (outside the browser, an
administrator is a caller with an active administrator's Entra object id), **U3** (an
unattended run uses a scoped tool only while its originator holds the scope) and **P1** (a scoped
result carries the scope as a discretion label). B covers pages, Teams tabs and tools with one
rule from existing groups, audience floor and labels.

The administrator binds each declared scope to people or groups; unbound means administrators only. A
scoped route admits holders; a scoped tool runs only when every reader of the chat holds
the scope (unattended: its originator); its result keeps the scope, and every later egress asks
again. What the kernel cannot establish is refused.

## Consequences

- 🟢 **Good:** "only these people" is a manifest entry and an administrator choice; no plugin keeps lists.
- 🔴 **Bad (accepted residual):** administrators are always included; their audit row is no
  control. Local-password administrators count only in the browser.
- 🔴 **Bad (accepted residual):** until non-administrator accounts exist, session routes narrow
  nothing and every routine, workflow and API key holds every scope.
- 🔴 **Bad (accepted residual):** an unattended run delivers to its originator's fixed destination
  without checking readers there.
- 🔴 **Bad (accepted residual):** a turn holding a scoped result cannot call web search or other
  tools; mixed rooms refuse later answers built on it.
- 🔴 **Bad (accepted residual):** a scope protects against callers, not plugin code
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md));
  writing back into the scope's own system trusts the plugin, to be revisited when the hub opens.
- 🔴 **Bad (accepted residual):** labels miss channel history, plugin storage and data from before
  a declaration; a label outlives its scope, leaving administrators only.
- 🔴 **Bad (accepted residual):** runs without a recorded originator (event firings), ownerless API
  keys and, without an audit store, all unattended runs cannot use scoped tools.
- 🔴 **Bad (accepted residual):** without a directory source a Teams tab admits only
  administrators; a newly added scope closes it until bound.
- 🔴 **Bad (accepted residual):** a binding follows the address to its next holder; a person with
  two principals needs two bindings; a removed group member keeps access for the snapshot's life;
  a restart may write a second admin-use row.

## Rules

The rules that implement this decision: [AGT-41](../areas/agent-model.md#agt-41), [AGT-73](../areas/agent-model-consultation.md#agt-73), [AGT-134](../areas/agent-model-access.md#agt-134), [AGT-135](../areas/agent-model-access.md#agt-135), [AGT-136](../areas/agent-model-access.md#agt-136), [AGT-137](../areas/agent-model-access.md#agt-137), [AGT-138](../areas/agent-model-access.md#agt-138), [AGT-139](../areas/agent-model-access.md#agt-139), [AGT-140](../areas/agent-model-access.md#agt-140), [PLG-93](../areas/plugin-platform-scopes.md#plg-93), [PLG-94](../areas/plugin-platform-scopes.md#plg-94), [PLG-95](../areas/plugin-platform-scopes.md#plg-95), [PLG-96](../areas/plugin-platform-scopes.md#plg-96), [PLG-97](../areas/plugin-platform-scopes.md#plg-97), [AUT-34](../areas/auth-api.md#aut-34), [AUT-50](../areas/auth-access.md#aut-50), [AUT-51](../areas/auth-access.md#aut-51), [AUT-52](../areas/auth-access.md#aut-52), [CON-36](../areas/conductor-actions.md#con-36).

## Changes
