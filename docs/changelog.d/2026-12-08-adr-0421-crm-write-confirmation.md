### Documented — CRM writes go through a preview draft bound to the asking person (ADR-0421) (2026-12-08)

byte5's sales team needs an agent that creates opportunities and adds notes in the Odoo CRM,
and `idaria-integration-odoo` is read-only by construction. ADR-0421 (Accepted) refines ADR-0005
for these tools: a propose tool stores a draft keyed by agent, conversation and the
caller principal of ADR-0032 and returns its preview; `odoo_crm_confirm` executes only the open
draft of the same person in the same conversation, within 15 minutes, once, never in the turn
that proposed and never unattended. Writes are limited to `crm.lead` `create` (opportunity,
first stage, tag `idaria`, a field allowlist) and `message_post` as an internal note
(`mail.mt_note`); no `mt_comment`, no `write`, no `unlink`. Writing is off by default
(`odoo_crm_writes_enabled`), runs over a second connection with a technical Odoo user, and goes
only to hosts in `odoo_crm_write_hosts` (default empty; a list of local hosts only blocks a
write to the host of the main connection). Odoo is the record, agent memory holds references.
Enforcement stays in the plugin until a kernel gate exists, a stated deviation from ADR-0005's
uniform enforcement, with the residual risks named in the record (among them: the key binds a
confirm to the asking person's turn, not to the author of the yes). Turn id and unattended mark
are read over the `turnContext` bridge, fail closed; the kernel follow-up is a `turnContext@1`
facade (ADR-0408). No code change in this repository, no migration.
