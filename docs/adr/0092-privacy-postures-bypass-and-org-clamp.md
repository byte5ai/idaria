# 0092 — Privacy posture: `guarded` by default, bypass by the tool's owner, one org clamp that fails closed

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main); per-plugin mode
  from Privacy Shield "Slice 2.5", clamp and posture in #1507, #1508, #1510, #1535, #1540, PR #1516 /
  #1537 / #1539
- **Replaces:** —

## Context

The data-plane boundary ([ADR-0094](0094-privacy-shield-data-plane-boundary.md)) turns every tool
result into a digest. Some sources are useless that way (document bodies, pages), and administrators
asked for a way to let a trusted source through. The drivers: a safe default for every plugin an
administrator installs and never configures; an opt-out is the decision of whoever owns the tool and is
visible afterwards; a compliance officer needs one switch the UI cannot undercut, and with it on,
"no shield" must mean "no answer", not "unmasked answer".

Who may opt a tool out of the shield, and how does an organisation that must not send personal
data to a model make sure nobody does?

## Considered Options

- **A — Per-plugin mode, resolved by the tool's owner, plus an absolute org clamp that fails
  closed:** granular and auditable; three levels (plugin, tool list, MCP server) to explain.
- **B — A global on/off switch for the shield:** simple; lost because one document tool would
  switch masking off for HR data too.
- **C — No bypass at all:** strongest default; lost because document-shaped sources become
  unusable and administrators would remove the shield.
- **D — Per-agent posture (the agent's privacy profile):** matches how administrators think about
  agents; not built, because it would have to survive the helper boundary and reach the agent's
  runtime configuration.

## Decision

Chosen option: **A**, because unconfigured plugins stay guarded, a bypass is a recorded act of
the tool's owner, and one switch gives an organisation a simple guarantee.

Every plugin that contributes tools gets a kernel-provided privacy setting: `guarded`
(default), `bypass`, or `per_tool` with a list of tool names; an MCP server can be flagged for
bypass. A tool follows its owner's setting: a tool a plugin registered follows that plugin, a
helper's setting covers only its tools, and an ownerless built-in tool is never bypassed. A
bypassed call is recorded on the turn's receipt and the turn stored as unprotected. The org
clamp `IDARIA_PRIVACY_FORCE_GUARDED=true` forces every plugin, tool and MCP server to `guarded`
(MCP results ingested into the knowledge graph included), and the UI shows the setting as locked. With the clamp on, the instance refuses work it cannot
shield instead of doing it unmasked: removing the last privacy provider, a turn without a running
provider, the builder preview chat, memory jobs without a shield. It still boots and the administration UI
works, so the shield can be repaired. A subscription-CLI turn that must be guarded (an installed
shield or the clamp) and has no privacy handle is refused before it starts; with a handle it runs
masked (ADR 0195, part of [ADR-0017](0017-model-gateway-and-execution-contexts.md)). The posture
is reported to signed-in administrators, not on the public `/health`. The public MCP endpoint applies no
bypass. The agent's privacy profile is metadata no runtime path reads, and the UI
labels it "not enforced".

## Consequences

- 🟢 **Good:** An unconfigured plugin is guarded; a bypass is a recorded administrator act.
- 🟢 **Good:** One switch gives an organisation a guarantee the UI cannot weaken.
- 🔴 **Bad (accepted residual):** Without the clamp, an instance with no privacy provider masks
  nothing and runs; the dashboard says so; nothing stops it.
- 🔴 **Bad (accepted residual):** A bypassed tool's returned error text reaches the model as
  returned; only a thrown message is withheld under bypass (ADR 0078).
- 🔴 **Bad (accepted residual):** On a guarded instance (installed shield or clamp), a
  subscription-CLI turn without a privacy handle gets no answer.
- 🔴 **Bad (accepted residual):** Three levels of posture (plugin, tool list, MCP server) must be
  explained to administrators.
- ⚪ **Neutral:** Enforcing the agent's privacy profile is a new decision that must
  update the security architecture.

## Rules

The rules that implement this decision: [PRV-3](../areas/privacy.md#prv-3),
[PRV-4](../areas/privacy.md#prv-4), [WUI-26](../areas/web-ui-agents.md#wui-26),
[WUI-34](../areas/web-ui-admin.md#wui-34).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
