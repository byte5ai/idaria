### Documented — A CRM write names a person or a neutral phrase; note texts reach the model on an operator entry (ADR-0429) (2026-12-08)

The end-to-end test of the sales team left two decisions open. ADR-0429 supersedes
ADR-0421 in one point: the "recorded for" line of a CRM write (preview, log note, last line of a
note, answer) names the display name the channel stated (`callerUserRef.displayName`, today
Teams) and otherwise a fixed phrase that names the channel ("eine Person im Web-Chat von
idaria"), never a principal or another raw id. The principal stays in the draft key and the
plugin's log; the kernel follow-up is a display name for web-chat turns. Second, an owner
decision of 2026-12-08: the text of internal log notes on leads and opportunities (`mail.message.body`,
read pinned to `crm.lead`, subtype `mail.mt_note`, through the CRM toolkit) may reach the model
so that the CRM agent can summarise notes. Messages to followers and filed e-mail are not
readable. The plugin does not declare `body` in `piiFields`, and the operator adds one
scoped entry to the privacy guard's `non_personal_fields` (working form
`odoo_crm_execute:mail.message/body`); `author_id` stays masked, the identity detector still
masks the column on a hit, and removing the entry masks the text again from the next turn; what
earlier turns read stays in history, answers and memory. The operator writes the entry into the
setting and then confirms the field on the field-classification page, which writes the audit row
that names the field. The record states that this deviates from the purpose of
`non_personal_fields` (ADR-0091, ADR-0094) for this one field, names the accepted residual risks
(names and what people wrote about people reach every model of the turn, also the display name in
the last line of a note the agent wrote; a note can carry text meant as an instruction to the
agent, bounded by the preview and confirmation of every write) and why the clearing is the
operator's: plugins cannot declare a column as not personal (byte5ai/idaria#2588), and for free
text they should not. The Odoo rights of the technical user bound the read; the asking person
needs none of their own. Follow-ups: byte5ai/idaria#2593 (display name for web-chat turns),
byte5ai/idaria#2588, ADR-0428 (proposed, automatic remembering per agent), and the help text of
`non_personal_fields`. ADR-0421 gets a note on its status line only. No code change in this
repository, no migration.
