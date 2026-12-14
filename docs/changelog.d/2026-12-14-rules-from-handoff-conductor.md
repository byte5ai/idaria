### Conductor rules moved from the handoff and the security doc into the area specs

The binding Conductor statements of `docs/kernel-agent-handoff.md` and `docs/security-architecture.md` (§7, §7a, §7d,
§10r, §10zg, §10zh, §10zk) that no spec held yet are now rules CON-42 to CON-73: inbound and outbound webhooks
(CON-42–48), schedule zones, group administration, template routes, plugin templates, run tokens, response schemas and
timers (CON-49–57), publish validation, builder templates and people search, default bot, ephemeral run state, boot order,
conductor-only update confirmation (CON-58–66), run failure causes, reserved context keys, run and delete routes, the
typed-result purge (CON-67–71) and the label purge and fail-closed reads (CON-72–73); CON-16 now states that a kept
schedule row without a declared zone keeps its zone.
