### Fast-lane hand-off keeps an over-long JSON result valid, declared person fields stay masked (#2704)

When the fast lane missed after its tool call had run, `fastLaneCallOf` cut an output over
12,000 characters mid-text. The cut JSON was no longer valid, so the Privacy Shield interned the
replayed `tool_result` as one free-text value and the tool's declared `piiFields` (for example
`records[].partner_id[1]` of `odoo_query`) matched nothing. The hand-off now shortens by whole
records, like integration-odoo 0.9.2 (#38). JSON that fits once compacted passes whole. An array
of records keeps its leading records. An envelope (one array of records beside what the shield's
envelope also accepts: scalars, Odoo pairs, empty lists) keeps its head and leading records, and
gets `truncated: true` and, if it states a numeric `count`, the number kept; both are envelope
metadata keys of the shield, never a column. Anything else over the limit (text that is not JSON,
JSON of another shape, a head or first record that alone exceeds the limit) is omitted and
replaced by a data-free kernel note (fail closed); an `Error:` output keeps its prefix so the
round stays flagged as failed. The note after the replayed result tells the agent when the result
was omitted. The limit (ADR 0265) is unchanged. Test: `middleware/test/fastLaneHandoffPii.test.ts`.
