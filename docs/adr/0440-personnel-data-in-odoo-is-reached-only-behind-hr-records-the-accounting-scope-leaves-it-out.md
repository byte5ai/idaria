# 0440 — Personnel data in Odoo is reached only behind `hr.records`: what the accounting scope leaves out, how it recognises it, and what remains

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** owner (decisions of 2026-12-08: personnel data is filtered out of the accounting
  scope, not only documented; timesheet lines that name an employee, payments to and from
  employees in bank and cash journals and totals Odoo computes over all journal items leave
  the scope; contacts that were private addresses before an Odoo upgrade stay a documented
  limit), idaria maintainers (recognition, request forms)
- **Supersedes:** none. Applies
  [ADR-0424](0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
  to the Odoo integration and states the integration's rule that point 6 of
  [ADR-0439](0439-the-verifier-reads-scoped-data-on-behalf-of-the-checked-turn.md) relies on;
  both stay as written.

## Context and Problem Statement

`@idaria/agent-odoo-hr` serves HR records behind the access scope `hr.records` (ADR-0424): at
each call the kernel decides whether everyone who reads the answer holds the scope. The plugin
reads Odoo through `@idaria/integration-odoo`, and the integration offers more ways to the same
database: its generic read tools, the accounting toolkit, the CRM toolkit
([ADR-0421](0421-crm-writes-go-through-a-preview-draft-bound-to-the-asking-person.md)), the
entity sync into the knowledge graph, and the service `odoo.client`, which other plugins and the
kernel consume.

The integration groups the Odoo models it reads into sets it calls scopes as well: the
accounting scope, the HR scope and the CRM scope. Those are lists of models a toolkit reads.
They are not access scopes in the sense of ADR-0424, nobody is bound to them, and the only
access scope in this record is `hr.records`.

An access scope is checked where a tool or a route is registered with it. It decides nothing
about another way to the same records. And personnel data in Odoo is not confined to the HR
models. Pay is posted to the ledger, on payroll accounts and in payroll journals. Working time
is kept as analytic lines. Older Odoo versions keep an employee's private address as a contact.
An accounting agent is made available to people who work with invoices and cost centres, not to
people who may know what a colleague earns.

Where does the line between accounting data and personnel data run in the Odoo integration, how
does the integration recognise which side a record is on, and what does it do where it cannot
tell?

## Decision Drivers

- One way to personnel data: `hr.records`. Who may see it is decided in one place, by the
  operator's binding (ADR-0424).
- Filter out, do not only document (owner). An operator must not have to rebuild the rights of
  the Odoo user to keep pay out of an accounting answer.
- Fail closed. Where the integration cannot establish what a request reaches, or which records
  are personnel data, it reads nothing.
- The accounting scope stays useful: invoices, payments, partners, ledgers and cost centres
  remain readable, and so does master data without a personal reference.
- The rule holds on any chart of accounts and on every supported Odoo version, without a
  default that is right for one chart and wrong for the next.
- The operator sees when the recognition rests on less than it should.
- No claim the rule does not keep: what it does not cover is named in this record.

## Considered Options

Where the line is drawn:

- **A — The integration leaves personnel data out of every way but the HR plugin's.**
- **B — A second access scope, declared by the integration, for the accounting data that
  touches personnel.**
- **C — Document it: the accounting scope contains payroll postings, and the operator narrows
  the Odoo user.**

How payroll accounts and journals are recognised:

- **N — The operator names them per instance; names are recognised in addition, always; a
  notice shows while no codes are set.**
- **K — Built-in account codes of the common charts of accounts as the default.**

## Decision Outcome

Chosen: **A** with **N** (owner decisions of 2026-12-08; the mechanism by the maintainers). A
keeps `hr.records` the one answer to "who may see personnel data from Odoo", and it needs no
new concept: the kernel contract does not change. N works on a chart the integration has never
seen and tells the operator when it rests on names alone.

### 1. Personnel data has one way out of Odoo

Personnel data from Odoo, which is the records of the HR models and payroll, is served by
`@idaria/agent-odoo-hr` behind `hr.records` and by nothing else.

| Way to Odoo | Personnel data |
|---|---|
| Tools and pages of `@idaria/agent-odoo-hr` | yes, behind `hr.records` (ADR-0424) |
| Generic read tools of the integration | no; they read the accounting scope only |
| Accounting toolkit | no |
| CRM toolkit (ADR-0421) | no |
| `odoo.client` for `@idaria/agent-odoo-hr` | the full client |
| `odoo.client` for every other plugin and for the kernel | no; a read-only facade under the rules of the generic tools |
| Entity sync into the knowledge graph | no, beyond the directory data of ADR-0439 point 9 |

A request for an HR model on a way that does not serve it is refused before anything is sent
to Odoo, with a stable code and a pointer to the HR tools. Through `odoo.client`, which fields
a model has (its schema) stays readable, without the protected fields: a schema is not a
record.

The kernel is a consumer like any other. Its verifier reads HR records through the HR plugin's
scoped tool (ADR-0439) and gets none from the integration's client.

### 2. What the accounting scope leaves out

| Left out | Reason |
|---|---|
| Payroll accounts and payroll journals | Their postings show pay per person or per small group. |
| Every journal entry in a payroll journal or with a line on a payroll account, with all its lines, their analytic lines and its payments | An entry is one fact. Its other lines carry the same amounts. |
| Private employee contacts (Odoo 16 and older, where an employee's private address is a contact) | A home address is personnel data. From Odoo 17 on it is kept on the employee record, an HR model; work contacts stay readable. |
| Payments to and from employees: every entry in a bank or cash journal that names an employee's work contact, with all its lines and its payments (owner decision, point 9) | A salary transfer is pay also before it is matched to its payroll entry. |
| Timesheet lines: analytic lines that name an employee (owner decision) | Working time per person is personnel data. HR reads it through the HR plugin. |
| Totals Odoo computes over all journal items, for a partner or a cost centre (owner decision) | Odoo computes them over records the scope does not read, so they would contain what the scope leaves out. Sums come from grouped reads over the records the scope does read. |

Each line holds for every kind of read (a search, a count, a grouped sum, a read by id) and on
the generic tools, the accounting toolkit and the `odoo.client` facade alike. What is left out
is absent, not masked: a sum over journal items is the sum without payroll, and a record that
is left out reads as a record that is not there.

### 3. Recognising payroll accounts and journals

- **The operator names them.** The plugin's setup has one field for payroll accounts (codes,
  code prefixes and code ranges) and one for payroll journals (journal codes), per instance.
- **Names are recognised as well, always.** An account or journal named like payroll in a
  German or English chart is left out whether or not its code is configured. Configuration
  adds to the name rule and never switches it off.
- **No built-in codes.** The integration ships no account numbers of any chart of accounts.
- **A notice on the plugin page** shows while no codes are set, while an entry is not a code,
  and while the configured codes match nothing in Odoo.
- **Unknown means nothing is read.** A new payroll entry is left out from its first read. When
  the integration cannot determine which records the accounting scope covers, the read is
  refused with a stable code and no partial result.

### 4. A request is accepted only in a known form

The line of points 1 and 2 holds only if a request cannot reach across it by the way it is
written. The integration therefore does not rely on a list of forbidden forms. It accepts a
request only when it has one of the forms it knows and has checked, and refuses every other
request before it leaves for Odoo. This holds in every scope (accounting, HR, CRM) and on every way of
point 1.

- **A reference from one record to another is judged by the model it leads to**, read from
  Odoo's own schema, not by how a field is named. Inside the scope's models a reference is
  followed under the rules of that scope, point 2 included. A record of a model outside the
  scope is named by its identifier and its name and by nothing else. Some models are closed to
  every scope and are not reached through a reference at all.
- **The schema comes first.** Before a read, the integration reads the schema of the model
  concerned. A request whose schema cannot be read, or whose reference cannot be resolved, is
  refused.
- **Results follow the same rule as requests.** What a request may not name does not come
  back in an answer either.
- **A refusal is not an error path with a different outcome.** Every failure on the way (an
  unknown form, an unreadable schema, a filter that cannot be built) ends in a refusal with a
  stable code, never in a wider or a partial read.

The forms themselves are the integration's code and tests, not part of this record. They may
grow, form by form, each one checked against points 1 and 2.

### 5. Master data

Countries, states and currencies carry no personal reference. They are readable in the
accounting scope and the CRM scope, also when reached from a partner or an invoice.

### 6. The knowledge graph

The entity sync leaves the accounts, journals and contacts of point 2 out of the knowledge
graph. Directory data about employees in the graph (name, work e-mail and phone, position,
department) is not `hr.records` and stays as ADR-0439 point 9 has it.

### 7. Whose rule this is

This is a rule of `@idaria/integration-odoo`. The kernel contract does not change: the
integration declares no access scope, `hr.records` stays the HR plugin's, and the kernel
enforces what ADR-0424 says and nothing more. The kernel relies on the rule in one place,
ADR-0439 point 6.

A new way from the integration to Odoo (a tool, a toolkit, a service, a sync) is checked
against this record before it ships: it either serves no personnel data or is the HR plugin's
and sits behind `hr.records`. A model that turns out to carry personnel data joins point 2, or
the HR scope, in the integration's change, with a line in its changelog.

### 8. Limits accepted

- **Contacts that were private addresses before an upgrade.** From Odoo 17 on a contact no
  longer says that it once was an employee's private address. After an upgrade from Odoo 16
  such contacts are ordinary contacts and are not recognised. The setup guide tells the
  operator to archive them (owner decision: documented, not solved in code).
- **Nodes already in the knowledge graph.** Nodes synced before an instance runs this rule
  stay until they are removed. Removing them is a step of the rollout, per instance.
- **Recognition by name can miss an account.** A payroll account with an unusual name and no
  configured code is not recognised. The notice of point 3 shows exactly then.
- **Payments are recognised by the contact they name.** Point 9 rests on the employee's
  contact being named on the entry.
- **The line is the integration's, not Odoo's.** The integration's Odoo user keeps the rights
  the HR plugin needs. Nothing in Odoo stops a request the integration lets through.
- **Plugin trust.** The rule protects against callers, not against plugin code. A plugin runs
  in the kernel process
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)),
  and a plugin with an Odoo connection of its own is not bound by this record.
- **Administrators.** They hold every scope (ADR-0424 point 4). This record changes nothing
  for them.

### 9. Payments to and from employees

Points 2 and 3 recognise payroll by its account and its journal. A salary that is paid out
stands in a bank or cash journal as well, and until it is matched to its payroll entry
nothing there says that it is pay. The owner decided (2026-12-08) that these entries leave
the accounting scope too:

- **The rule.** An entry in a bank or cash journal that names an employee's work contact is
  left out of the accounting scope, with all its lines and its payments. It joins the entries
  of point 2 and is treated like them in every kind of read.
- **It is recognised by the person, not by the purpose.** The integration does not try to
  tell a salary from an expense refund or from an employee paying an invoice. Every payment
  to or from an employee is left out.
- **The contact itself stays readable.** An employee's work contact is a contact like any
  other, for example as a customer. Its invoices and everything else outside bank and cash
  journals stay in the accounting scope.
- **Former employees count.** An archived employee's payments are left out as before.
- **Without the HR app** an Odoo has no employees, and the rule leaves nothing out.

### Consequences

- 🟢 **Good:** "Who may see personnel data from Odoo" has one answer on an instance: the
  people and groups the operator bound to `hr.records`, and administrators.
- 🟢 **Good:** An accounting agent can be made available widely. Its answers contain no pay,
  no private address and no working time of a colleague, within the limits of point 8.
- 🟢 **Good:** No new concept and no kernel change. Other plugins that consume `odoo.client`
  keep working for accounting data.
- 🟢 **Good:** Every unknown ends closed: an unknown request form, an unreadable schema and an
  undeterminable filter each end in a refusal.
- 🔴 **Bad:** Figures from the accounting scope are figures without payroll. A profit and loss
  total read through an accounting agent differs from the one in Odoo by the payroll entries,
  and a partner's or cost centre's total has to be summed from the readable items. Operators
  and the people who ask need to know this.
- 🔴 **Bad:** A whole journal entry is left out when one of its lines is on a payroll account.
  A mixed entry takes its non-payroll lines with it.
- 🔴 **Bad:** Every payment to or from an employee is left out of bank and cash journals,
  also one that is not pay (point 9). An employee who is a customer as well shows with their
  invoices and without their payments, and bank figures from the accounting scope are
  figures without these entries.
- 🔴 **Bad:** The setup needs the operator. Until payroll codes are configured the recognition
  rests on names (point 8), and a wrong code range hides accounts that are not payroll.
- 🔴 **Bad:** A request in a form the integration does not know is refused although it would
  have been harmless. Agents will meet refusals for reads Odoo itself would answer; the list
  of forms grows with use.
- 🔴 **Bad:** Each read costs a schema read first (cached) and carries the filter of point 2.
- 🔴 **Bad (accepted):** the limits of point 8.
- ⚪ **Neutral:** Removing earlier graph nodes is part of each instance's rollout.
- ⚪ **Neutral:** Payroll figures for people who may see them are a question for the HR
  plugin's tools, behind `hr.records`, not for a wider accounting scope.

## Pros and Cons of the Options

### A — The integration leaves personnel data out of every way but the HR plugin's

- 🟢 One scope, one binding, one audit trail for personnel data (ADR-0424 points 2 and 12).
- 🟢 Holds for agents, for other plugins and for kernel code alike, because it sits where
  every request to Odoo passes.
- 🔴 The integration must recognise personnel data inside accounting models, which is never
  exact (point 8).
- 🔴 Accounting answers are incomplete by design.

### B — A second access scope in the integration (rejected)

- 🟢 People who may see payroll postings in the ledger could be bound separately from HR.
- 🔴 It duplicates `hr.records`: two scopes for the same facts about the same people, bound
  on two plugin pages, and a person bound to one and not the other gets an answer nobody
  intended.
- 🔴 It raises the integration's floor. A plugin that registers a scoped tool needs a kernel
  that enforces scopes (ADR-0424 point 11), which the integration otherwise does not.
- 🔴 The generic tools and `odoo.client` would still need the filter of option A for every
  caller without the second scope. B adds to A; it does not replace it.

### C — Document it and leave it to the Odoo user's rights (rejected)

- 🟢 Nothing to build, and accounting figures stay complete.
- 🔴 The owner decided against it: the product, not the operator's Odoo configuration, keeps
  pay out of accounting answers.
- 🔴 One Odoo user serves the HR plugin and the accounting tools. Narrowing it for one
  narrows it for both.
- 🔴 `hr.records` would hold at the HR tool and not for the same facts in the ledger.

### N — Operator configuration, names always, a notice

- 🟢 Right for any chart of accounts once configured, and not empty before: the name rule
  works from the first read.
- 🟢 The operator sees the weaker state instead of trusting a silent default.
- 🔴 Names are a heuristic, in two languages.
- 🔴 One more setup step.

### K — Built-in codes of common charts of accounts (rejected)

- 🟢 No setup on an instance that uses one of the known charts unchanged.
- 🔴 The charts contradict each other: a code range that is payroll in one chart is something
  else in another. A default would hide ordinary accounts on one instance and miss payroll on
  the next, both silently.
- 🔴 Instances extend and renumber their charts. A built-in list looks like coverage it does
  not give.

## More Information

- Applies ADR-0424 (one scope, bound by the operator; administrators; audit) and states the
  integration's side of ADR-0439 point 6 (no second path for the verifier) and point 9
  (directory data in the graph). Works with
  [ADR-0019](0019-discretion-as-information-flow-control.md) (what a read behind `hr.records`
  returned keeps its label),
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)
  (directory data), ADR-0421 (the CRM scope) and ADR-0411 (plugin trust).
- Implementation: `byte5ai/idaria-integration-odoo` 0.9.0, used together with
  `byte5ai/idaria-agent-odoo-hr` 0.6.0, which serves HR data behind `hr.records`. The request
  forms, the recognition and their tests live in the integration's repository; its changelog
  and setup guide describe the setup fields and the notice.
- No kernel change and no plugin-api change belong to this record.
- Operator-facing description: `docs/security-architecture.md` §5b-1a.
