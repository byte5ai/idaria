### Changed — bot, clarifying question, sign-in mode and acknowledgement in code, schema and API (2026-12-11)

**Breaking.** The code follows four more glossary words, with no alias for the old names. The
steps for administrators, plugin authors and API clients are in `docs/upgrading.md`.

- **Bot.** An agent's own account on a channel is its bot: table `agent_bots`, routes
  `/api/v1/operator/agents/:slug/bots[/:channelType]` (answer field `bot`), agent list field
  `own_bot_channels`, blueprint manifest words `requires: [own_bot]` and `adds: [own_bot_send]`,
  plugin-api `asOwnBot` and `ownBotChannelTypes`, error codes `agent_has_bot`, `bot_not_found`,
  `bot_release_failed`, `agent_bots_unavailable`, audit actions `agent.bot.set|delete`. A person's
  account on a channel is still a channel identity (`ChannelIdentity`, `channel_identity.link`).
- **Clarifying question.** `pendingClarifyingQuestion` / `PendingClarifyingQuestion` on a turn
  result and on the stream's `done`, the in-band tool-result key `_pendingClarifyingQuestion`, the
  Builder route `POST /drafts/:id/clarifying-question/:choiceId` and its events
  `clarifying_question_required|resolved`. The tool the model calls is still `ask_user_choice`.
- **Sign-in mode.** An MCP server's `delegation` is its sign-in mode: column
  `mcp_servers.sign_in_mode`, route `PUT /mcp-servers/:id/sign-in-mode`, field `signInMode`,
  catalog key `recommended_sign_in_mode`, error codes `invalid_sign_in_mode`,
  `sign_in_mode_confirmation_required`, `sign_in_mode_identity_unresolved`, audit action
  `mcp_server.sign_in_mode_change`. The values `per_user` and `service` are unchanged.
- **Acknowledgement.** The administrator's yes to a verdict: tables
  `skill_verdict_acknowledgements` and `mcp_tool_verdict_acknowledgements`, columns
  `acknowledged_by|at` (and `acknowledged_severity` on `plugin_verdicts`), routes
  `POST …/verdict/acknowledgement` (skills, MCP tools, store plugins), error codes
  `mcp_server_has_unacknowledged_risks`, `mcp_tool_unacknowledged_risk`,
  `store.acknowledgement_failed`, audit action `mcp_server.verdict_acknowledgement`. Receipts and
  the acknowledgement of a workflow incident are untouched.
- **Migration:** core `0158_bot_sign_in_mode_acknowledgement.sql` renames the three tables, their
  constraints, indexes and triggers, the eight columns and the CHECK
  `mcp_servers_sign_in_mode_chk`. No row and no stored value changes; rows of `admin_audit` keep
  the action names they were written with. It is not undone by an image rollback.
- **Refused by name, not read:** a blueprint manifest with `own_channel_identity` or
  `own_identity_send` (upload, install, boot); a request body with `delegation` on the two MCP
  routes (`400 retired_field`); a catalog document with `recommended_delegation` (the source is
  skipped and logged). A plugin tool result that still carries `_pendingUserChoice` raises no card
  and is logged with the key to write.
- **Tests:** `botVocabularyGuard`, `clarifyingQuestionVocabularyGuard`,
  `signInModeVocabularyGuard`, `acknowledgementVocabularyGuard` (old names stay out, frozen names
  stay), `botSignInModeAcknowledgementMigration.pg` (0158 against old-shaped data),
  `mcpSignInModeBackfillMigration.pg` (the gate now covers both names of the column),
  `retiredManifestNames`, `retiredClarifyingQuestionKey`, `mcpCuratedCatalog`, `mcpGrantsRoute`.
- **Not renamed, a later step:** the channel SDK's `AgentIdentityProvider` contract, the Teams
  tables `agent_teams_identities`, the route `/teams-identity` and the send outcome `no_identity`.
