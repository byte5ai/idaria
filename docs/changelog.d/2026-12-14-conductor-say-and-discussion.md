### Fixed — a pending discussion floor is the discussion's own, and every start checks bot presence (2026-12-14)

A `say` step accepted a `pending` ephemeral attachment from any persisted workflow's run, so a run could speak into a
chat whose floor a discussion had just claimed but not yet attached (#2880). The say service now accepts a pending row
only from the discussion run that claimed it: the run's discussion cast must hold both the speaking agent and the agent
that claimed the row; any other run gets `said: false` with reason `foreign_pending` (CON-8). The administrator route
`POST /api/v1/admin/conductors/discussions` also skipped the bot-presence check that the chat start made, so a
discussion could start with a participant whose bot was not in the chat and whose turns were then dropped (#2881). The
presence check now lives in the discussion service, so both start paths refuse up front with
`400 conductor.discussion_agent_not_present`; a failed presence lookup refuses too (CON-9).
