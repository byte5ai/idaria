### Changed — the help of `non_personal_fields` names the ADR-0429 exception (#2597) (2026-12-08)

The help text of the privacy-guard setting `non_personal_fields` said "never list a field that
can hold a person" without naming the one exception ADR-0429 decides: the text of internal log
notes on CRM leads and opportunities (`odoo_crm_execute:mail.message/body`). It now names that
one exception, says that listing it is the instance's own decision that sends names and note
content to the model (risks in ADR-0429), and tells the operator to release the field on
Admin › Field classification ("Release anyway") after a turn has read a note while it was still
masked, instead of typing the entry (a typed entry keeps the field off that page), so the audit
log names the field and the rating the release overrode. Help text only, in English and German;
`@idaria/plugin-privacy-guard` 0.16.6. No behaviour change, no migration.
