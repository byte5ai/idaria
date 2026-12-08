### Docs — ADR 0440: personnel data in Odoo is reached only behind `hr.records` (2026-12-08)

New record, status Proposed: [ADR-0440](../adr/0440-personnel-data-in-odoo-is-reached-only-behind-hr-records-the-accounting-scope-leaves-it-out.md).
It states the rule of `@idaria/integration-odoo` that ADR 0424 and ADR 0439 rely on. HR records
and payroll from Odoo are served by `@idaria/agent-odoo-hr` behind `hr.records` and by nothing
else: not by the integration's generic read tools, the accounting or CRM toolkit, the entity
sync, or `odoo.client` for other plugins and the kernel. The accounting scope leaves out payroll
accounts and journals (operator configuration per instance, recognition by name in addition,
a notice while no codes are set), the journal entries on them with lines and payments, private
employee contacts (Odoo 16 and older), timesheet lines that name an employee and totals Odoo
computes over all journal items. Requests are accepted only in known, checked forms and are
refused otherwise; countries, states and currencies stay readable. The record names the
accepted limits and one open point (salary payments on bank and clearing accounts), which the
owner decides before the record is accepted. No code changes; `docs/security-architecture.md`
§5b-1a gains the operator-facing paragraph.
