### Fixed — a turn's agent and person are the kernel's, not the plugin's (#2507, #2525, #2526, ADR-0409) (2026-12-07)

The agent turn the kernel opens (`openAgentTurn`, and `actingAgent` for the fast lane) now
carries the identity established at turn start: agent slug, user, canonical user, account
and MCP key. `ctx.tools.invoke` runs a handler with exactly that identity (a named agent's
slug for a system module, none for a call on no agent's account), and the readers that
decide reach or ownership read it instead of the shared turn scope: `ctx.memory` and the
plugin memory tool, `ctx.mcp`, `manage_routine`, the trigger tools, `deliver_data`, the
credential broker and process memory. A turn a plugin states through `chatAgent@1` keeps
`userId` only when the plugin holds the turn's channel (its origin passed the ADR-0302 check,
or it is a channel plugin stating none); otherwise the user is the kernel's (the agent turn,
or the turn the dispatcher handed to a channel's service such as the canvas helper) or none.
Neither `chatAgent@1` nor `CoreApi.handleTurnStream` lets a turn inherit the identity fields
of the scope the plugin called from. `CoreApi.handleTurnStream` refuses a turn that states
another channel's origin (it used to run with the origin dropped) and an API-key sender from
any channel but `@idaria/channel-api`. `fastLaneCall` is never taken from a plugin; only the
kernel's fast-lane wrapper sets it. The raw `mcp` service is kernel-only (plugins use
`ctx.mcp`) and `consultation` bundled-only; the kernel's MCP token provider takes the MCP
identity of an agent turn from the turn, not from its scope. On the subscription-CLI runtime
plugin memory of a CLI agent's turn now lives in that agent's namespace, as in-process; notes
written to the `default` tree before are not moved. No SDK type change, no migration, no new
environment variable.
