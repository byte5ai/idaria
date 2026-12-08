### Added — workflow steps no agent can run: `conductor_only` (ADR 0423) (2026-12-08)

A manifest capability may declare `conductor_only: true` next to `deterministic_action: true`. The
kernel then runs its tool only as the action of a Conductor step of the declaring plugin. The
registry hides such a tool from every ordinary lookup (agents, helpers, the model's tool loop,
trigger data actions, tool servers, setup option resolvers, the canvas action path); only the run
executor finds it (`getAction`), and the stored handler runs the plugin's code only inside that
step's action scope, which now carries the action id and the declaring plugin, ends when the step
settles and is cleared at every turn entry. `ctx.tools.invoke` refuses it with
`ToolInvokePermissionError` code `conductor_only`, ahead of every grant; the Builder preview offers
it to no model. An invalid declaration (not a boolean, without `deterministic_action`, with
`canvas_output`) fails the activation. Refusals are logged as `[security-audit] conductor-only`,
folded per tool, route and caller for an hour; a refusal at the handler gate is an error each
time. The admin API reports `conductor_only_tools`; a package upload that drops the flag needs
the update confirmation `removes_conductor_only` (with `conductor_only_removed` and
`agents_gaining_tools`). `@idaria/plugin-api` 1.131.0 adds `readConductorOnlyDeclarations` and
`CONDUCTOR_ONLY_REFUSAL_CODE`. No migration, no new ENV variable.

Also: the Conductor action scope is now a module-private store (no global key a plugin could
enter), every turn entry including `Orchestrator.runTurn` (verifier, routines) clears it, the
`deterministicActionRegistry` service is a read-only view for plugins, and the Builder's name
collision check sees `conductor_only` tools. Behaviour change for all actions: when two plugins
declare the same action id, the step runs nothing.
