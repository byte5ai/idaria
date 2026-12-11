# 0089 — AI disclosure is computed behind the model, in the outgoing contract, and only an administrator can switch it off

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main); epic #642 with
  #643 (carrier, PR #661), #644, #645, #646, #647, #648; frequency setting #2087
- **Replaces:** —

## Context

EU AI Act Art. 50 requires that people can tell they are talking to an AI and that generated
artefacts are marked. idaria answers through channel plugins, and administrators give agents
human-sounding names and personalities ([ADR-0012](0012-agents-are-virtual-employees.md)). An
instruction in the system prompt can be ignored by the model and is overridden by the personality
configuration: an administrator who names the assistant would have switched disclosure off without ever
deciding to. The drivers: the disclosure must not depend on model compliance or personality settings,
must reach channels with no provenance slot of their own, and public claims must be covered by
code; a missing disclosure is a compliance gap, a repeated one only noise.

Where is the disclosure produced so that it holds on every channel, including ones that do not
exist yet?

## Considered Options

- **A — Compute it after the model, in the outgoing contract every channel shares:** two
  redundant carriers, plus static machine-readable marks where a format has a slot.
- **B — A system-prompt instruction:** natural wording; lost because the model may ignore it and
  the personality overrides it.
- **C — Leave it to each channel plugin:** best native rendering; lost because every new or
  third-party channel is a new chance to forget it.

## Decision

Chosen option: **A**, because it is deterministic
([ADR-0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md)), channel-agnostic
and visible to the administrator, and a new channel inherits it without code of its own.

Whether and at which level a turn is marked is resolved behind the model, from the administrator setup
only; nothing the assistant identity, a personality or the system prompt says can suppress it. Every
answer carries the disclosure twice: as a structured field, and as a line folded into the answer
text, the one field every channel plugin must render. The line is folded on the first turn of a scope;
when the scope or the record of having shown it is unavailable, it is folded anyway (a repeat is
only noise). Disclosure is on by default; only an explicit administrator setting turns it off, and an
administrator note follows the line without replacing it. The resolved level per channel is reported on
`/health`, the dashboard flags a deviation from the default, and boot warns only then. Files and
API responses carry static machine-readable marks (document properties, a PNG text chunk, an
`X-AI-Generated` header and provenance on the chat API, `_meta` on public MCP results), with no
timestamp, turn id or model id, because stores are content-addressed and a per-render value would
break deduplication. How often visible markers appear is the administrator setting of #2087 under
[ADR-0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md).

## Consequences

- 🟢 **Good:** A personality or a non-compliant model cannot remove the disclosure.
- 🟢 **Good:** A new channel inherits it without code of its own.
- 🔴 **Bad (accepted residual):** A line inside the answer text is cruder than a native label.
- 🔴 **Bad (accepted residual):** The kernel cannot force a third-party channel plugin to render the
  answer text unchanged.
- 🔴 **Bad (accepted residual):** Plain text in Teams, Slack, Telegram and WhatsApp carries no
  machine-readable mark; `.xlsx` is marked more coarsely than `.docx`; two provenance vocabularies
  exist (`AIGenerated` in files, `aiGenerated` in envelopes).
- 🔴 **Bad (accepted residual):** Per-channel overrides take effect only where a turn carries a
  channel kind; an override for `email` or `web` is accepted and shown but does not apply.
- ⚪ **Neutral:** C2PA is not implemented.

## Rules

The rules that implement this decision: [PRV-1](../areas/privacy.md#prv-1),
[PRV-2](../areas/privacy.md#prv-2), [WUI-34](../areas/web-ui-admin.md#wui-34).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
