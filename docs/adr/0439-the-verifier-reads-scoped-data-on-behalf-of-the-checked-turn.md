# 0439 — The verifier reads scoped data on behalf of the checked turn

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** owner (decision of 2026-12-08: the verifier keeps checking HR statements, and
  reads HR data only where the audience of the checked turn holds the scope), idaria maintainers
- **Supersedes:** none. Adds one caller to point 8 of
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  and one rule to the re-read of
  [ADR-0070](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md); both
  stay as written.

## Context and Problem Statement

The answer verifier checks an answer after the agent turn ended (ADR-0070). For a hard claim it
reads the source system again, as kernel code, and compares. For Odoo figures that read went
through the integration's client, not through a tool.

Since ADR-0424 a tool can need an access scope, and the HR plugin registers its tool for HR
records with the scope `hr.records`. The agent's own call is then decided against the people who
read its answer. The verifier's read would not be: it reaches the same records with no check.
Its verdict says whether an HR figure in the answer was right, a contradiction carries the value
found, and a correction retry hands that value to the model. A scope that holds for the tool and
not for the check of the answer holds for neither.

ADR-0424 has no row for this caller. Point 8 lists whom a call is for by what started the work;
a kernel service that calls a tool after the turn has "none of the above on record" and never
runs it. At the same time the Odoo integration stopped handing HR records to any consumer of its
client but the HR plugin, so without a decision no HR claim is checked any more.

How does a kernel check that runs after a turn read data behind an access scope, without
becoming a way around the scope?

## Decision Drivers

- HR statements stay verified (owner). A wrong leave balance or a wrong amount is where a check
  is worth most.
- The same check as the tool: the readers at the time of the read, administrators hold every
  scope, an unattended run rests on its originator. No bypass and no grant of its own for the
  verifier.
- The one check point of ADR-0424 point 8 stays one.
- The verifier reads nothing the checked agent could not have read itself.
- Fail closed, and honestly: without a tool, a scope or a known turn the claim is unverified,
  never "checked" (the driver of ADR-0070).
- What a scoped read returned keeps its scope (P1 of ADR-0424), also when the verifier read it.

## Considered Options

- **T — The verifier reads through the plugin's scoped tool, in a context the kernel kept from
  the checked pass.**
- **S — The HR plugin offers a read service of its own for the verifier.**
- **G — The kernel checks the scope itself and then reads with the full client.**
- **N — HR claims stay unverified.**

## Decision Outcome

Chosen option: **T** (owner decision of 2026-12-08 on keeping the check and on whose scope
decides; the mechanism by the maintainers). It is the only option in which the verifier's read
is decided by the code that decides the agent's read.

### 1. One more caller in point 8 of ADR-0424

| The handler is reached from | The call is for | It runs when |
|---|---|---|
| A kernel check after the turn, on behalf of the checked turn: the verifier's re-read for a pass of that turn | whom that pass's own tool calls were for: the readers of the conversation, or the originator of the unattended run | every reader holds the scope at the time of the read, or point 9 of ADR-0424 |

Without a checked pass on record this caller is the last row of that table, as before: nobody
the kernel can name, so the tool never runs. The text of ADR-0424 does not change.

### 2. The kernel binds a verification to the pass it checks

When a pass starts, the orchestrator keeps what a verification of it needs: whom the pass's
tool calls are for (the kernel's own record, ADR-0424 point 8), its label state, and its turn
id, agent and clock. This *verification context* is kept per pass, keyed on the pass's input
and handed out once (`takeVerificationContext`). A correction retry is a pass of its own and is
verified under its own context, not under the first pass's. The context is kernel state: no
plugin reads or states it.

The readers are a reference, not a list. They are enumerated again when the verifier reads, so
someone who joined the conversation between the answer and its check counts.

### 3. Only the read runs in that context

The context is put back around the scoped read alone (`runInVerificationContext` around the
reader's `execute`). The rest of the verification, its model requests (ADR-0099) and its graph
reads, runs outside it, as before.

### 4. The read goes through the registry's check point

HR records are read through the HR plugin's tool `odoo_hr_execute`, with the handler the tool
registry hands out, which is the checking wrapper of ADR-0424 point 8 and never the plugin's
handler itself. The kernel takes the tool only when the registry holds that name as the tool of
`@idaria/agent-odoo-hr` registered with `hr.records`; anything else under the name is no source.
Behind the check the plugin's own rules for the tool apply as they do to an agent's call.

A refusal, an error text and a shortened result are no evidence: the claim stays unverified.

### 5. Only what the checked agent could have read

The verifier is handed the HR reader only when the checked agent holds the tool itself
([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)). The scope is the second
condition, as for the agent's call.

### 6. There is no second path

HR models (`hr.*`, `resource.*`) reach the verifier through that reader and nowhere else. The
integration's client hands the verifier no HR records (the integration's rule, in
`idaria-integration-odoo`). Without the tool, without the scope or outside a known pass nothing
is read and the claim is `unverified`. Every other model is read as before.

### 7. The read labels the pass

The result carries the scope as a label into the label state of the checked pass (ADR-0424
point 10). The kernel also keeps it on the request, and every later pass of that request starts
with it (`verificationLabels` on the request's replay ledger,
[ADR-0075](0075-one-request-runs-each-tool-once-and-records-the-delivered-answer.md)). A
correction retry whose prompt names the value found is therefore checked at its egress like any
answer built on a scoped result.

### 8. Stored contradictions keep no values

`verifier_contradictions` carries no label. For a contradiction that rests on a scoped read the
row keeps the claim's id, type and source and nothing of its content: a fixed placeholder for
the claim text, no claimed value, no value found, no detail. The values stay in the verdict,
which goes to the readers the read was decided against.

A contradiction the evidence judge finds without a scoped read of its own, from the tool
results the turn recorded, is not marked scoped. Its row keeps the claim text: a sentence of
the answer the asker already received.

### 9. Directory data in the graph is not `hr.records`

The knowledge graph's `hr.employee` and `hr.department` nodes hold a person's name, work e-mail
and work phone, position and department. That is directory data, of the kind the directory of
[ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)
holds about the same people; the verifier and other graph readers read it without the scope.
Everything else about an employee is behind `hr.records`.

### 10. Audit

The read runs with the turn id and agent of the checked pass, so the rows and log lines of
ADR-0424 point 12 (`access_scope.admin_use`, `access_scope.unattended_use`, a refusal) are
written as for the pass's own call. In an unattended run a read whose audit row cannot be
written is refused, and the claim stays unverified.

### Consequences

- 🟢 **Good:** HR statements are still checked for the people who may see HR data, and the
  check tells nobody else anything: not through the verdict, the retry or the stored row.
- 🟢 **Good:** The verifier has no grant, no client and no check of its own. A later change to
  how a scope is decided reaches it without a second edit.
- 🟢 **Good:** Every missing part ends in "unverified", which ADR-0070 never shows as confirmed.
- 🔴 **Bad (accepted):** In `shadow` mode, and where a request has no re-entry ledger, the
  pass's turn row is written before the verification. A label the verification adds does not
  reach that row. What rests on the read there is the verdict's badge and counts, about one bit
  per claim; no retry is built and no answer text changes.
- 🔴 **Bad (accepted):** The kernel names one plugin's tool, its plugin id and its scope
  (`verifierScope.ts`). The verifier already knows Odoo models, and the failure direction is
  closed: a renamed tool or scope leaves HR claims unverified, it opens nothing. A second
  scoped source for the verifier gets its own reader under the row of point 1; a general
  declaration ("this tool is the read path for these models") is a later record.
- 🔴 **Bad (accepted):** The check point trusts what the plugin registered, and the plugin runs
  in the kernel process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).
  This record adds no protection against plugin code.
- 🔴 **Bad:** Where one reader lacks the scope, or the checked agent does not hold the tool, HR
  claims are unverified, and in `enforce` such an answer goes out with the unconfirmed badge
  (ADR-0070). That is the scope working; it reads as the verifier doing less in mixed rooms.
- 🔴 **Bad:** A pass that follows a scoped verification holds the scope's label, so the limits
  of ADR-0424 point 10 on tool calls that leave the kernel apply to the correction retry.
- ⚪ **Neutral:** Point 9 covers the named fields only. A sync that wrote more about an
  employee into those nodes would put that data outside the scope and needs its own decision.
- ⚪ **Neutral:** Closing the gap of the shadow path means writing the turn row after the
  verification. That is the turn-record order of ADR-0075 and is not decided here.

## Pros and Cons of the Options

### T — Through the scoped tool, in the checked pass's context

- 🟢 One check point decides the agent's read and the verifier's read: readers per call,
  administrators, originators, audit, label.
- 🟢 The plugin's own rules for the tool hold for the verifier too.
- 🔴 The kernel must keep a context per pass and hand it to code that runs after the turn.
- 🔴 The kernel knows a plugin's tool by name and by its input shape.

### S — A read service of the HR plugin for the verifier (rejected)

- 🟢 No tool name in the kernel; the plugin owns every way to its data.
- 🔴 A second way to the same records beside the tool, with a check of its own or none. "One
  place" of ADR-0424 point 8 would hold for tools and not for the data.
- 🔴 The service would have to learn whom the read is for. Either the kernel tells it through a
  new contract, or the plugin decides, and a plugin never names people (ADR-0424).
- 🔴 Every plugin with a scope would need such a service before its claims can be checked.

### G — A kernel gate and the full client for the verifier (rejected)

- 🟢 Independent of a tool's name and input shape; the checker keeps the reads it builds today.
- 🔴 A second scope check beside the registry's. Audit, the originator rule and the label would
  each have to be repeated there, and would drift.
- 🔴 The verifier would hold a client that reads every HR record, without the plugin's own
  rules, and the integration would have to hand kernel code that client again: the exception
  it has just closed.

### N — HR claims stay unverified (rejected)

- 🟢 Nothing to build, and no kernel read of scoped data at all.
- 🔴 The owner wants these statements checked: they are the ones a person acts on.
- 🔴 Every HR answer would carry the unconfirmed badge, also for people who hold the scope.

## More Information

- Adds to ADR-0424 (points 8, 9, 10 and 12 apply unchanged to the new caller) and to ADR-0070
  (what the deterministic re-read may reach). Works with ADR-0099 (the verifier's model requests
  keep the turn's privacy view), ADR-0075 (passes of one request),
  [ADR-0019](0019-discretion-as-information-flow-control.md) (labels), ADR-0393 (tool grants),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md) (whose turn it is), ADR-0300 and ADR-0411.
- Change: byte5ai/idaria#2678. The HR tool with its scope comes with `idaria-agent-odoo-hr`
  0.6.0; the integration's rule for HR records with byte5ai/idaria-integration-odoo#27.
- Code: `middleware/packages/harness-orchestrator/src/verifierScope.ts` (`VerificationContext`,
  `runInVerificationContext`, `scopedHrReader`), `orchestrator.ts` (`takeVerificationContext`,
  `keepVerificationLabels`), `verifierJudge.ts`, `toolReplayLedger.ts` (`verificationLabels`);
  `middleware/packages/harness-verifier/src/scopedReading.ts`, `deterministicChecker.ts`
  (`CheckContext.hrReader`), `verifierStore.ts`.
- Tests: `middleware/test/accessScopes/verifierHrScope.test.ts`,
  `middleware/test/accessScopes/verifierLabelsReentry.test.ts`; the hand-out of the checking
  wrapper is pinned by `middleware/test/accessScopes/toolCheckPoint.test.ts`.
- Operator-facing description: `docs/security-architecture.md` §5b-1a.
