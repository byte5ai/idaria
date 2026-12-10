# Extraction prompt (phase 2 subagents)

The agent sends this to a read-only-by-intent subagent per batch of records, filling in
`{AREA}`, `{RECORDS}` and `{OUT}`. The subagent writes one file and returns a short summary.

---

You are helping migrate ADRs in the repo at `/Users/yk-byte5/Developer/idaria-adr-split`
(branch `docs/adr-split-migration`). Do **not** change any file except the one output file
named below. Do not commit, do not push.

**Goal.** For the area **`{AREA}`**, extract every *binding statement* from these ADR records
and check each against the code:

{RECORDS}

Each record is `docs/adr/<NNNN>-*.md`. Read each one **in full** (status line, context,
decision, consequences, numbered items, "More Information").

**Binding statement** = a rule, contract, default, limit, invariant, error behaviour (status
codes, refusal codes, fail-open/fail-closed), or an accepted residual risk. Context, drivers,
options, history and rationale are *not* binding statements. A statement that a later record
replaced is not binding in its old form: when a record's Status says it was amended or
superseded by another record, read the amending part of the other record and give the statement
as it now holds, citing both.

**Ownership.** Each statement belongs to exactly one area: the one that owns the code it binds.
Areas: `product-docs` (licence, docs), `agent-model` (virtual employees, envelope/grants of an
agent, consultation, teams/leads, discretion labels as agent rules, triggers/routines, identity
guard, workforce plans, agent config), `facilitators`, `plugin-platform` (plugin manifest,
plugin-api, PluginContext services, plugin install/DB/routes/scopes), `builder`, `turn-pipeline`
(tool loop, stream events, verifier, fast lane, plans, turn origin), `models`, `privacy`
(Privacy Shield, egress, receipts, AI disclosure), `auth` (sessions, API keys, secrets,
credential broker, outbound, audit), `memory` (graph, persistence, migrations, object storage),
`conductor`, `channels`, `mcp`, `builtin-tools`, `web-ui` (operator UI in `byte5ai/idaria-admin`,
local clone at `/Users/yk-byte5/Developer/idaria-admin`), `desktop`, `deployment`, `ci-process`.
Only statements owned by `{AREA}` are written out in full. Statements owned by another area are
listed under "Deferred" in one line each with the owner area, so nothing gets lost.

**Code check** (for statements owned by `{AREA}`): search the code (`rg` in `middleware/`,
`packages/`, `scripts/`, `.github/`, and for UI rules the idaria-admin clone) for the identifiers,
routes, status codes, defaults and limits the statement names. Mark:
- `OK <file:line>` when the code does it;
- `DEVIATION: <what the code does instead> <file:line>` when it does not (also when an
  identifier no longer exists, a limit differs, or a route is gone);
- `UNVERIFIABLE: <why>` when it is a process rule or lives outside the repos.
Be concrete and brief. Never change code.

**Output.** Write the file `{OUT}` in exactly this form (Markdown):

```
## ADR NNNN — <title>
Class: <class given for the record in the list above> · Status line: <as written, shortened>
- [item 3] <the statement, complete: conditions, limits, defaults, codes, who may do what.
  As short as possible, never weaker.> — OK middleware/src/x.ts:120
- [risk] <accepted residual risk, who accepted it> — UNVERIFIABLE: risk
- [—] <statement from unnumbered prose> — DEVIATION: <…> file:line
Deferred: <area>: <one-line statement>; <area>: <one-line statement>
Notes: <contradictions with other records, unclear meaning, anything the migrator must decide>
```

`[item n]` / `[rule n]` keeps the record's own numbering (code comments cite "ADR 0387 item 5").
Use `[—]` for unnumbered text. Do not summarise away limits, defaults, refusal codes or residual
risks. Do not invent rules the record does not state.

**Return** only a 3–6 line summary: number of statements per record owned by `{AREA}`, number of
deviations, and any record whose meaning you could not determine.
