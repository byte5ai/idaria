# 0492 — A result that bypasses the Privacy Shield is personal by the tool's declaration, not by the bypass

- **Date:** 2026-12-18
- **Deciders:** idaria maintainers (issue #3211)
- **Replaces:** every administrator bypass labelling its turn `classification:personal`

## Context

An administrator may let a tool's results reach the model raw
([ADR-0092](0092-privacy-postures-bypass-and-org-clamp.md)). Discretion
([ADR-0019](0019-discretion-as-information-flow-control.md)) then labelled the turn
`classification:personal`, whatever the tool returned. The label stays with the chat, travels with
recall, and is refused by every integration whose declared readership does not accept it, by other
agents, and by rooms where a reader lacks the right to personal fields. One web search under bypass
therefore locked a chat out of those egresses for good, although it had read public pages, and no
log line said why. When does a bypassed result count as personal data?

## Considered Options

- **A — The tool's declaration decides:** personal when the tool declares personal fields, or when
  it has no way to declare them (a tool of an MCP server).
- **B — Every bypass is personal (the previous approach):** fails closed, but it lost on the issue:
  the bypass exists for document-shaped and public sources, and exactly those became unusable.
- **C — Ask the shield whether it would have masked a field:** the shield masks by default
  everything it does not recognise as structural, free text included. A search hit would stay
  personal; nothing gained over B.
- **D — Run the shield's detectors over the result:** their patterns over-match on purpose (a postal
  code with a city, long digit runs), and names need a model. Public results would be personal most
  of the time and at random, which a deterministic flow rule must not be.
- **E — A new declaration "this tool returns public data":** exact, but a plugin-contract change
  for a statement the existing declaration of personal fields already implies.

## Decision

Chosen option: **A**, because it is deterministic, needs no new contract, and uses the statement a
plugin author is already asked to make for every field with personal data.

A result that passes the shield raw makes its turn `classification:personal` when the tool that
returned it declares personal fields, on its registration or on its helper wrapper, or when the
tool belongs to an MCP server. The result itself is not read. A bypassed plugin tool that declares
no personal field adds only the label of its source system. What does not change: a bypass is not
applied in a room where a reader lacks the right to personal fields, the bypassed call is on the
turn's privacy evidence, the turn is stored as unprotected and kept out of recall under a shield,
and a system the administrator declared restricted keeps its restricted source label. A refused
tool call now writes a log line naming the tool, the target system, the reason codes and the
classification that was not accepted.

## Consequences

- 🟢 **Good:** A bypassed web search or document source no longer blocks later writes, consultations
  and answers of its chat.
- 🟢 **Good:** An administrator finds the reason for a refusal in the log, not only in the audit table.
- 🔴 **Bad (accepted residual):** A plugin tool that returns personal data, declares no personal
  field and is set to bypass adds no classification label. Within that turn its data can then be
  written to an integration whose readership does not accept personal data, or reach another agent.
  Bounded by the administrator's own decision to bypass that tool, by the unprotected mark that
  keeps the turn out of shielded recall, and by the restricted source label where one is declared.
- 🔴 **Bad (accepted residual):** An MCP server that returns only public data stays personal under
  bypass; its administrator declares a readership that accepts the classification where needed.
- ⚪ **Neutral:** A plugin that handles personal data must declare its personal fields for the
  label to appear; the plugin guide already requires the declaration for masking.

## Rules

The rules that implement this decision: [PRV-34](../areas/privacy-runtime.md#prv-34).

## Changes
