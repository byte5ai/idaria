# 0494 — A result that bypasses the Privacy Shield is personal unless the kernel knows it is not

- **Date:** 2026-12-19
- **Deciders:** idaria maintainers (issue #3211)
- **Replaces:** every administrator bypass labelling its turn `classification:personal`

## Context

An administrator may let a tool's results reach the model raw
([ADR-0092](0092-privacy-postures-bypass-and-org-clamp.md)). Discretion
([ADR-0019](0019-discretion-as-information-flow-control.md)) then labelled the turn
`classification:personal`, whatever the tool returned. The label stays with the chat, travels with
recall, and is refused by every integration whose declared readership does not accept it, by other
agents, and by rooms where a reader lacks the right to personal fields. One web search under bypass
therefore locked a chat out of those egresses for good, although it had read public pages. When does a bypassed result not count as personal data?

## Considered Options

- **A — Personal unless cleared:** a bypassed result is personal, except where the tool declares
  that it returns public information only, or the field classification passes every field the
  kernel has seen of the tool unmasked.
- **B — Every bypass is personal (the previous approach):** fails closed, but the bypass exists for
  document-shaped and public sources, and exactly those became unusable.
- **C — Personal only when the tool declares personal fields:** no new contract, but it fails open:
  an HR or CRM plugin without the declaration would lose the label under bypass, and its data could
  leave to a system that does not accept it.
- **D — Run the shield's detectors over the result:** their patterns over-match on purpose, and
  names need a model. Public results would be personal at random.
- **E — Reuse the declaration of non-personal columns:** it proposes structural columns such as
  status codes. A search hit's title and excerpt are free text, and it lists columns, not the result.

## Decision

Chosen option: **A**, because it fails closed like B, is deterministic, and frees exactly the
sources for which something positive is known.

A result that passes the shield raw makes its turn `classification:personal`. It does not when one
of two things holds, and the tool neither declares personal fields nor belongs to an MCP server:

- the plugin registered the tool with the statement that it returns public information only, a new
  optional registration option of the plugin API; the bundled Web Search makes it;
- the field classification knows the tool from results that ran under the shield, and every such
  field is confirmed by an administrator or auto-approved, so the shield itself would pass the
  whole result unmasked.

The result itself is not read. The kernel answers the second question from a list it holds in
memory and reloads at most once a minute; before the first load, after a failed load and for a tool
the list does not know, the tool is not cleared. Unchanged: no bypass in a room where a reader lacks
the right to personal fields, the bypassed call on the turn's privacy evidence, and the turn stored
as unprotected. A refused tool call writes a log line naming the tool, the target system, the
reason codes and the classification that was not accepted.

## Consequences

- 🟢 **Good:** A bypassed web search no longer blocks later writes, consultations and answers of
  its chat, and a plugin that says nothing about its result keeps the label.
- 🟢 **Good:** An administrator finds the reason for a refusal in the log, not only in the audit table.
- 🔴 **Bad (accepted residual):** The statement of public results is the plugin author's word; the
  kernel cannot check it. A plugin that makes it falsely loses the label under bypass. Bounded by
  the administrator's decision to install the plugin and to bypass it, and by declared personal
  fields, which win over the statement.
- 🔴 **Bad (accepted residual):** A field the administrator takes back keeps its tool cleared for
  up to a minute, until the list is reloaded.
- 🔴 **Bad (accepted residual):** A public source of another plugin stays personal under bypass
  until its author makes the statement; an MCP server cannot make it.

## Rules

The rules that implement this decision: [PRV-34](../areas/privacy-runtime.md#prv-34).

## Changes
