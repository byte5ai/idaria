# 0066 — A plugin UI is a static bundle in a same-origin frame, styled only through the kernel's vocabulary and themed by the host

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (epic #470, #784, #793; recorded retroactively); host theming by
  the owner (byte5) on 2026-12-01
- **Replaces:** —

## Context

A plugin ZIP ([ADR-0001](0001-plugin-distribution-via-signed-zip.md)) could ship one hand-written
HTML file. The first plugin with a real administrator UI needed a compiled app that looks like the
product, follows its theme and calls its routes with the administrator's session. Rendering unstyled on the administrator's screen is the worst failure.
Since the administration UI has its own repository and design
([ADR-0364](0364-operator-ui-lives-in-its-own-repository-core-pins-a-commit.md)), a plugin must look
like whatever shell shows it, a third party's included.

How does a plugin bring a UI, how is it styled, and how far is it trusted?

## Considered Options

- **A — Bundle in the ZIP, kernel-served, in a sandboxed same-origin frame; only the kernel's class
  vocabulary, whose role variables the host themes.**
- **B — Hand-written HTML only:** a visible downgrade: no components, no i18n, no theme.
- **C — Opaque-origin frame, the plugin's API kernel-proxied under permissive CORS:** an allowed `null`
  origin matches every opaque origin, a weaker boundary, plus a proxy. Without a proxy every data call failed.
- **D — Bundles on a distinct origin:** clean isolation, but a second hostname, TLS and cross-origin
  auth on every install target while plugin server code runs unsandboxed.
- **E — Module federation or a shell build variant:** not viable with the shell's App Router; a variant
  keeps the plugin in the kernel build.
- **F — Plugins serve their own assets:** traversal and content-type decisions in every plugin; styles
  drift from the shell.
- **G — Kernel sheet alone, from a frozen token copy:** plugin pages looked like another product.
- **H — Copy the administration UI's tokens into the kernel on every pin bump:** freezes the design between bumps;
  a third-party host cannot theme.
- **I — The host serves the whole sheet:** a host missing one class renders it unstyled.

## Decision

Chosen option: **A**, because it works on every install target without extra hostnames, keeps a
styled fallback, and is honest about trust: a plugin's server half already runs in the kernel's
process, so a same-origin UI gives a malicious author nothing new.

The kernel serves a plugin's `ui/` bundle through one static handler that decides file safety, under a
strict CSP without inline styles; the shell hosts it at `/plugin-ui/<pluginId>`
in a frame allowing scripts, forms and same origin, no popups. A ZIP holds no CSS; a plugin
links the kernel-generated sheet, a fixed utility vocabulary; ingest rejects arbitrary Tailwind values,
inline styles and `<h1>` headings in markup. Every rule reads versioned role variables with a kernel
fallback; the host serves the sheet URL with its theme appended and applies theme, palette and
locale to the frame. Once plugin server code is sandboxed, a distinct origin is mandatory and
this decision reopens.

## Consequences

- 🟢 **Good:** A plugin UI follows the shell's design without a kernel release; nothing renders
  unstyled when a host sets nothing.
- 🔴 **Bad (accepted residual):** A browser-only compromise of a plugin UI inherits the administrator's same-origin administration surface and can write into the top document.
  There is no CSRF layer.
- 🔴 **Bad (accepted residual):** With scripts and same origin the frame can drop its
  sandbox attribute.
- 🔴 **Bad (accepted residual):** The vocabulary is closed; a plugin needing another class waits for a
  kernel release.
- 🔴 **Bad (accepted residual):** The generated sheet is committed; forgetting to regenerate it fails CI.
- 🔴 **Bad (accepted residual):** A host themes colours, type, radii and shadows, not component shapes
  or heading weights.
- 🔴 **Bad (accepted residual):** A plugin relying on inline styles is refused at its next upload.
  CSSOM styles and runtime headings stay unchecked.
- 🔴 **Bad (accepted residual):** The look depends on two repositories; a badly mapped role is only
  visible in the browser.

## Rules

The rules that implement this decision: [BLD-10](../areas/builder.md#bld-10),
[BLD-11](../areas/builder.md#bld-11), [BLD-12](../areas/builder.md#bld-12),
[WUI-21](../areas/web-ui-plugins.md#wui-21).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
