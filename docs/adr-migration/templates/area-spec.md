# <Area name> — rules

<!--
An area spec holds the binding rules of one area: contracts, defaults, limits, invariants,
error behaviour, accepted residual risks. It names identifiers, paths and codes freely.
It is edited in the same pull request as the code it describes (ADR-0451); no new ADR is
needed to change a rule. At most 4,000 words; past that, split into <area>-<part>.md.

Rule ids: <PREFIX>-<n>, never renumbered, never reused. A removed rule leaves its id in
"Retired rules" with the PR that removed it.
Every rule ends with its source: the ADR it implements, and during the migration the original
record and rule number ("Source: ADR 0447 rule 5"), because code comments cite those.
-->

**Code:** <where the area lives: packages, folders, plugin repos>
**Decisions:** [ADR-NNNN](../adr/NNNN-....md) <title>, [ADR-MMMM](../adr/MMMM-....md) <title>

## <Sub-topic>

<a id="prefix-1"></a>**<PREFIX>-1** — <One rule, stated so it can be checked against the code.
Conditions, limits and the refusal behaviour stay complete.>
*Source: ADR NNNN (rule n).*

<a id="prefix-2"></a>**<PREFIX>-2** — <…> ⚠ drift: <what the code does instead; see DRIFT.md>
*Source: ADR NNNN.*

## Accepted residual risks

<a id="prefix-3"></a>**<PREFIX>-3** — <The risk, who accepted it, and what would close it.>
*Source: ADR NNNN.*

## Retired rules

| Id | Removed in | Why |
| -- | ---------- | --- |
