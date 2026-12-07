### Fixed — broad-reach entry binding, team revision, install notes per request (#2513, #2515, #2516, ADR-0410) (2026-12-07)

Three follow-ups of the #2459 review. **Default-agent confirmation binds its entry (#2513):** the
`default_agent` check of `PUT /api/v1/operator/default-agents` names the entry
(`target: { principal, channel_type }`, in the 409, its message and the
`agent.broad_reach_default` audit), and `confirmToken` binds it. The token prefix moves to
`brc3:`; a `brc2:` token, or a token shown for another entry of the same agent, is answered with
a fresh refusal (`staleConfirmation: true`). **Team member add claims the revision in the store
(#2515):** `PUT …/team/members/:member` claims the lead's `team` revision inside the transaction
of `AgentTeamStore.addMember`, after the store's own cycle check (`claimConfigRevisionWith` in
`@idaria/orchestrator`); a refused or no-op add moves no revision, a stale revision writes no
edge. **Operator install note per request (#2516):** `OperatorInstallIntents.note()` returns an
id; a provisioning run that ends without installing voids only the note of its own request, and
a run that ends `installed` for a room that was already recorded (`alreadyInstalled: true` from
the runner) voids its note at once instead of after ten minutes. ADR-0410 also records the owner
decision on #2517: the broad-reach lock stays per kernel process while one instance runs one
kernel; the database-wide serialisation belongs to the ADR that allows several. Operator UI
follow-up: show `target` in the confirmation dialog (`byte5ai/idaria-admin`).
