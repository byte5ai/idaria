### Documented — A CRM write names a person or a neutral phrase; note texts reach the model on an operator entry (ADR-0429) (2026-12-08)

The end-to-end test of the sales team left two decisions open. ADR-0429 (Proposed) supersedes
ADR-0421 in one point: the "recorded for" line of a CRM write (preview, log note, last line of a
note, answer) names the display name the channel stated (`callerUserRef.displayName`, today
Teams) and otherwise a fixed phrase that names the channel ("eine Person im Web-Chat von
idaria"), never a principal or another raw id. The principal stays in the draft key and the
plugin's log; the kernel follow-up is a display name for web-chat turns. Second, an owner
decision of 2026-12-08: the text of internal log notes on opportunities (`mail.message.body`,
read pinned to `crm.lead`, subtype `mail.mt_note`, through the CRM toolkit) may reach the model
so that the CRM agent can summarise notes. Messages to followers and filed e-mail are not
readable. The plugin does not declare `body` in `piiFields`, and the operator adds one
scoped entry to the privacy guard's `non_personal_fields` (working form
`odoo_crm_execute:mail.message/body`); `author_id` stays masked, the identity detector still
masks the column on a hit, and removing the entry masks the text again from the next turn. The
record names the accepted residual risk (names and what people wrote about people reach the
model, also the display name in the last line of a note the agent wrote) and why the clearing is the
operator's: plugins cannot declare a column as not personal (byte5ai/idaria#2588), and for free
text they should not. ADR-0421 gets a note on its status line only. No code change in this
repository, no migration.
