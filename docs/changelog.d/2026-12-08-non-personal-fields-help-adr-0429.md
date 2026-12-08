### Changed — the help of `non_personal_fields` names the ADR-0429 exception (#2597) (2026-12-08)

The help text of the privacy-guard setting `non_personal_fields` said "never list a field that
can hold a person" without naming the one exception ADR-0429 decides: the text of internal log
notes on CRM opportunities (`odoo_crm_execute:mail.message/body`). It now says that a free-text
field that can hold personal data belongs there only where an ADR decides it, names that
exception, and points to Admin › Field classification ("Release anyway"), so the audit log names
the field and what the release overrode. Help text only, in English and German;
`@idaria/plugin-privacy-guard` 0.16.6. No behaviour change, no migration.
