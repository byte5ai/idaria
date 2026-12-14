# 0017 — Every model call passes the kernel's model gateway inside an execution context; plugins get no raw model access

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77; revised by the owner (#2237, #2239, #2240, #2241)
- **Replaces:** direct model access from plugins and system functions

## Context

Plugins could reach models past every kernel control: the global `fetch`, `ctx.llm` calling the
provider directly, raw model services. System functions built provider pools from their own secret
copies, and the subscription CLI runs its own model and tool loop. Unattended work could
spend without limit and bypass the shield, model policy and audit. Runaway protection matters
more than per-call metering.

How does every model call stay inside a kernel-checked context with a known owner and limits?

## Considered Options

- **A — Kernel gateway, secrets only in kernel and model plugins, network sandbox.**
- **B — Convention plus monitoring:** lost: detects runaway spend only afterwards, guarantees no
  privacy.
- **C — Per-plugin API keys with provider-side limits:** lost: bypasses shield and model policy,
  spreads secrets across plugins.
- **D — One central gateway component:** lost to a per-adapter admission check: migration and
  key-precedence risk, no gain at the plugin boundary.
- **E — Refuse every subscription-CLI turn under a Privacy Shield:** ended:
  subscription agents could not answer on guarded instances; running them unmasked would break the
  shield's promise.
- **F — Refuse administrator-tool CLI helpers under any shield, or give operator jobs a privacy
  handle:** lost: the Builder on an API key already ran unmasked; the shield has no restore
  story for draft code.
- **G — Secret copies per system function, or a new dedicated scope:** lost: copies drift;
  a new scope moves every secret at once.

## Decision

Chosen: **A**; it puts policy, shield, usage attribution and kill switch on every call.

The gateway is an admission check every wire-format adapter makes before sending, plus a gate on
embedding and transcription. A call without an execution context is refused:
agent turn (helpers, capability calls, previews), execution scope (a blueprint plugin's process),
inbound processing (charged to the channel plugin until routed), operator job, or maintenance run
(only `embed`). Plugins never receive raw model clients or provider pools and reach models only
through `ctx.llm`, masked and restored in a guarded turn. Bundled system functions use the kernel's one provider pool; provider keys live in one kernel
scope, so a rotation reaches every function; differing function copies are set aside, never promoted. A
non-model plugin's network permission excludes every model provider endpoint. The subscription CLI
(`run_loop`) runs with built-in tools off, only the kernel's loopback tool server, an exact tool-set
check, an isolated profile, deadline, idle timeout and kill switch, without a per-call budget; under
a shield it runs masked through the turn's privacy handle, and without one it is refused before the
spawn. Builder and preview chat are operator jobs outside the shield, refused only by the org clamp;
the workflow builder reports a privacy refusal as "unavailable".

## Consequences

- 🟢 **Good:** A plugin bug cannot silently run up model costs or send unmasked data to a provider.
- 🔴 **Bad (accepted residual):** Every model call site must map to a context; coverage rests on a
  call-site test. Plugins calling model APIs directly break. The network permission is a policy, not
  a boundary: bundled clients and raw sockets bypass it
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).
- 🔴 **Bad (accepted residual):** Under the shield the CLI stream holds back up to a line or 96
  characters, its tool-use events show placeholders, and a CLI helper in a guarded turn sees
  interned digests of its tools' results and cannot render rows.
- 🔴 **Bad (accepted residual):** Operator-job content reaches the model unmasked on a guarded
  instance unless the org clamp is set.

- 🔴 **Bad (accepted residual):** No dedicated key for background jobs; a function that alone held a
  key loses that provider until the administrator enters it under model access; the fact check shares the
  pool's retry budget.

## Rules

The rules that implement this decision: [PLG-10](../areas/plugin-platform.md#plg-10),
[PLG-11](../areas/plugin-platform.md#plg-11), [PLG-12](../areas/plugin-platform.md#plg-12),
[MOD-8](../areas/models.md#mod-8), [MOD-17](../areas/models-gateway.md#mod-17),
[MOD-18](../areas/models-gateway.md#mod-18), [MOD-19](../areas/models-gateway.md#mod-19),
[MOD-20](../areas/models-gateway.md#mod-20), [PRV-4](../areas/privacy.md#prv-4),
[PRV-11](../areas/privacy-receipts.md#prv-11), [PRV-13](../areas/privacy-provenance.md#prv-13),
[PRV-35](../areas/privacy-runtime.md#prv-35), [BLD-27](../areas/builder-plugin-builder.md#bld-27),
[CON-38](../areas/conductor-actions.md#con-38).

## Changes

- 2026-12-14, #2786, #2788: egress residual and inbound charging added.
