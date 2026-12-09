### Fixed — kernel state writers are one-time boot handles; an old message no longer makes an engine turn attended (2026-12-09)

Follow-ups of ADR 0442 (#2696, #2697, #2698), recorded as an addendum to ADR 0442 (rules 11–13).

- **Remaining global slots (#2696).** The CLI profile directory and the archetype registry
  are module state of `@idaria/orchestrator` instead of `Symbol.for` slots on `globalThis`;
  their writers are boot handles (`installCliProfile`, `installArchetypeRegistry`) the
  kernel takes when `src/index.ts` loads. The model gateway records the wrappers it made in a
  module `WeakSet` instead of a property marker, so only this module decides that a service
  is already gated.
- **Boot handles instead of package exports (#2697).** The router's lookup setters
  (`installRouterLookups`), the engine-turn opener (`installEngineTurns`, handed to the
  `agentTurn` service), the consultation opener (`installConsultationRuns`, handed to the
  consultation broker) and the CLI tool call binder (`installToolCallContext`, taken by the
  CLI runtime when it loads) open once; a second install throws. The package index no
  longer exports `setRoleMembership`, `setPrincipalRoles`, `setRoomAccess`,
  `setTeamRoomAccess`, `runAsEngineTurn`, `runWithToolCallContext`, `runAsConsultation`,
  `setCliProfileDir` or `registerArchetype`; the readers stay. Kernel wiring imports the
  installers through `src/platform/bootHandles.ts`.
- **Attended bound (#2698).** An engine turn counts as attended only when the inbound event it
  answers was stored at most ten minutes earlier (`ATTENDED_INBOUND_EVENT_MS`). An older event
  still names the caller, but the turn runs as unattended work (no parked MCP sign-in or input
  request, no team-lead consultation, no interactive tools); it is not refused. Such a turn,
  and one without an inbound event, now also carries `mcpUnattended` on its turn scope, so the
  subscription-CLI backend parks nothing either.

No migration, no new ENV variable, no plugin-api change: the removed names were kernel-internal
exports of `@idaria/orchestrator`, not part of the plugin contract.
