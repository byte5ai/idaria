### Changed — MCP input replay and the kernel's express app follow ADR 0447 (#2743, #2744, 2026-12-09)

The pending MCP input store and the MCP input replayer answer an orchestrator the kernel built, and
it reads them at each use instead of once when it is built (ADR 0447 rules 3 and 8). The reader is
no longer an export of `@idaria/orchestrator`. This also fixes the input card of an MCP tool after a
normal start: the agents were built before the kernel registered the replayer and stayed without
it until the agent runtime was activated again.

No request or response hands out the kernel's express app or a route object (ADR 0447 rule 5).
`req.app` and `res.app` are a stand-in that answers settings (`get`, `enabled`, `disabled`).
`req.route` has the matched `path` only and is fixed on each request when it enters the app. For
plugins: `req.ip`, `req.query`, `res.json`, `res.sendFile` and the like work as before;
`res.render` fails with an error, and other members of `req.app`, such as `locals`, do not exist.
