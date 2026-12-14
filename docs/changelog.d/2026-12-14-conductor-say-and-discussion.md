### Fixed — a pending discussion floor is the discussion's own, and every start checks bot presence (2026-12-14)

A `say` step accepted a `pending` ephemeral attachment from any persisted workflow's run, so a run could speak into a
chat whose floor a discussion had just claimed but not yet attached (#2880). The discussion start now binds the claimed
row to its own workflow after creating the workflow and before starting its run, and the say service refuses every
`pending` row with `said: false` and reason `foreign_pending` (CON-8); a cast that names the right agents is no proof of
being the claiming run. A bind that does not take refuses the start, and a run that fails to start releases the row; a
failed start gives back only the chat reservation it took itself, so a start that loses the bind to a concurrent one
cannot free the chat under the discussion that won. A second start no longer replaces the reservation of a start still
in flight; it is refused, and only a discussion reservation older than 2 minutes counts as stale. The administrator route
`POST /api/v1/admin/conductors/discussions` also skipped the bot-presence check that the chat start made, so a
discussion could start with a participant whose bot was not in the chat and whose turns were then dropped (#2881). The
presence check now lives in the discussion service and compares each participant's speaking identity (its own bot, or
the configured default bot when the chat's binding resolves it to that agent) with the bots present in the chat, so both start paths refuse up
front with `400 conductor.discussion_agent_not_present`; a failed presence lookup refuses too (CON-9).
