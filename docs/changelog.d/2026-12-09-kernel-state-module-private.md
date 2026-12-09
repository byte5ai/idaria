### Changed — kernel turn state in module-private stores, Conductor action scope behind a boot handle (2026-12-09)

Hardening of the kernel's turn state (#2602, #2603, #2662, #2663; #2601 open):

- **Module-private stores:** the engine-turn scope, the tool-call context of the subscription-CLI
  path, the consultation run, the routed sender, the live-turn list with its origin and turn
  stores, the router's room, team-room and role lookups and the plugin egress guard state no
  longer sit under `Symbol.for` keys on `globalThis`. `processWideStore` is gone. The kernel loads
  `@idaria/orchestrator` once; a second copy gets stores of its own that grant nothing. Tests that
  combine kernel modules with these stores import `@idaria/orchestrator/dist/…`.
- **Unattended mark on the kernel's record:** routine runs, trigger firings, Conductor agent steps
  and engine turns without an inbound event run as unattended work (`runAsUnattendedWork`). The
  agent turn opened inside records the mark, and `turnContext@1.isUnattended()` reads that record
  and the store, not the turn scope. Engine turns without an inbound event (a timer, a phase
  change) are now unattended (ADR 0442): an MCP sign-in or input request there ends as a typed
  refusal, no team-lead consultation starts from it, and its tool list drops `ask_user_choice` and
  `suggest_follow_ups`.
- **Conductor action scope:** only the handle `installConductorActionScope()` returns opens a
  scope. The kernel takes it when `src/index.ts` loads and passes it to the run executor
  (`wireConductor` → `RealStepEffectsDeps.conductorActions`); a second install throws.
- **Workflow-step turn scope (ADR 0438):** `runAsWorkflowStep` is gone. The scope opens only
  through the handle `installWorkflowStepTurns()` returns, taken at boot like the action scope
  and passed as `RealStepEffectsDeps.workflowStepTurns`; the package index exports only the
  readers. Without the handle a labelled run's agent step fails before its turn starts.
- **`turnContext@1` bridge (#2601):** unchanged. Its readers move in a follow-up: the facade
  answers no turn in a handler started through `ctx.tools.invoke`, where the knowledge graph bus,
  diagrams and the transcription quota still need the turn the scope names.
