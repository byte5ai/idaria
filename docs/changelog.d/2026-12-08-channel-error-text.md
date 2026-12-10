### Security — the kernel bounds failure text from channel plugins (ADR-0406) (2026-12-08)

ADR 0406 (channel plugins report a failure as a code and a fixed sentence) is Accepted, with its
kernel half. Every failure string a channel provider hands the kernel now passes
`boundChannelErrorText` (`src/channels/channelErrorText.ts`) before it is stored, shown or given
to a model: one line, cut at 300 characters, withheld when it looks like a raw error or a record
dump (the ADR 0078 check) or when it carries a URL, a bearer credential or an HTML page, replaced
then by `the channel reported <code>` and logged without the text. Codes that are not lower
snake case (one optional namespace segment, `graph.forbidden`) become `channel_error`, and an
`unreachable` outcome is rebuilt from code and message only. A provider that throws is never
quoted: the caller gets the kernel's sentence, the server log the original. Covered: conversation
send, card update and reaction (`conversationSendService`), targeted and own-identity direct
sends, the Conductor say step, roster reads (`rosterRegistry`, once for every reader), people
search, readiness reports and consent repair (`SessionCapabilityHub`, once for
`sessionCapabilities@1`, the scoped readiness check and the conversation-message hub), team
co-invitation and removal, room access, and the own-bot registration and status (state limited
to `running`/`stopped`/`unknown`). The kernel's own timeouts stay readable.

`@idaria/channel-sdk` 0.3.29 adds the optional `ConversationRoster.statusCode` and states the rule
on `AgentIdentityRefusal.message`, `AgentIdentityStatus.detail`, co-invite `detail` and
`statusDetail`; `@idaria/plugin-api` 1.121.1 states it on the `unreachable` outcomes of
`conversationSend` and `targetedSend` (documentation only). The plugin guides
(`middleware/assets/boilerplate/{integration,tool}/CLAUDE.md`) carry the rule. Open: the
role-source aggregation in the channel SDK (`safeRolesFor`) still quotes a throwing source; the
channel plugins replace their raw texts in their own patch releases. No migration, no new
environment variable.
