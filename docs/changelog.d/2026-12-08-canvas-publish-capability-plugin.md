### Changed — canvas publishing is a grant; system modules bring no model-facing tools (ADR 0413) (2026-12-08)

An agent with a grant set is offered a plugin's tools only when that plugin is granted to it,
and only capability plugins can be granted. The canvas helper `@idaria/ui-orchestrator` is a
system module and registered the canvas publish tools itself, so no named agent was ever
offered them: canvas views stayed unfilled and no refresh recipes were recorded (idaria#2510).
ADR 0413 decides that a system module brings no model-facing tools; the canvas publish tools
move into the capability plugin `@idaria/canvas-publish` (`idaria-ui-support`), which operators
grant per agent and which forwards to the helper's new `canvasPublish@1` service. In the kernel:
plugin-api 1.122.0 adds the optional `AgentEnvelope.holdsPlugin(pluginId)`, read live from the
agent's grant check, so the helper can show a missing grant instead of an empty canvas
(`src/platform/agentEnvelopeService.ts`); `ctx.tools.register` from a system module still
registers the tool (published helper versions call it as their own tool) and logs it once per
plugin and tool (`src/platform/systemModuleTools.ts`). Upgrade notes in `docs/upgrading.md`.
No migration, no new environment variable.
