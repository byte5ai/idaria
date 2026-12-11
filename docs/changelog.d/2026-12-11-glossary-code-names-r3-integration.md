### Code names of the glossary, wave R3: what the integration of the seven units fixed

The seven units of the wave (admin, agent runtime, blueprint and moderator, bot / clarifying
question / sign-in mode / acknowledgement, chat, Privacy Shield and fact check, plugin source and
fast lane) were merged into one branch. The integration found and fixed:

- **Stored data that a rename missed.** Routines migration `0017_routine_run_trace_agent_names.sql`
  moves the key `agentToolCalls` and the agent context in stored run traces. Memory migration
  `0003_chat_session_fast_lane_decision.sql` moves `fastLaneDecision` in stored web chats.
  Conductor `0024` also rewrites the `pass` map and the `stepResult` filter path of stored
  workflow triggers; core `0161` also moves the payload of trigger occurrences that wait to fire
  and the payload of persisted invites; core `0160` renames the CHECK constraints of the send log
  with its table.
- **The knowledge graph moves its agent runtime names after the start**, in batches
  (`agentRuntimeNamesBackfill.ts`, ledger row `backfill:agent_runtime_names`), instead of in a
  migration: a table-wide rewrite did not fit in the 10 s a plugin has to activate.
- **Bot presence** reads the topic of a stored Bot Framework reference under Microsoft's key
  again (`conversation.name`).
- **A hook bound to a chat or meeting does not hear an event that names its chat by the retired
  payload key** (`src/triggers/retiredEventPayloadKey.ts`); before, version skew widened the hook
  to every chat.
- **Two replicas booting together**: the one that loses the rename of the core ledger goes on
  instead of exiting once.
- **The instance migration of the rebrand** lists each table a later migration renames under both
  names, so it finds them on the schema of the old kernel.
- `@idaria/fast-path` is 0.8.0 (runtime exports renamed under the same id) and
  `@idaria/plugin-ui-helpers` is 0.2.2 (comments changed; ADR 0405).
- The list of renamed admin routes in `docs/upgrading.md` is generated from the code
  (`middleware/scripts/http-routes.mjs`) and pinned by `upgradingRenamedRoutes.test.ts`.
- New tests: `mutationCatalogFinds` (every hand mutant still finds its code),
  `coreLedgerAdoptionRace`, `botPresenceStoredRef.pg`, `chatSessionFastLaneDecisionMigration.pg`,
  `fastLanePackageVersion`, `rebrand/renamedTableLocations`.
- ADRs 0466 to 0478 record the thirteen code names; their rules are in the area specs (AGT-155,
  FAC-28, PRV-37, TRN-41 to TRN-44, CHN-27 to CHN-29, MCP-48 to MCP-50, PLG-135, PLG-136, AUT-57,
  AUT-58, MEM-42, DOC-31).

**Channel plugins must follow in the same step:** the kernel's delivery reference
`{ kind: "channel", channelId, conversationId }` is stored as `chatId` after the update, and an
event's chat is read from the payload key `chatId` only (`docs/upgrading.md`).
