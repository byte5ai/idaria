### Fixed — plugin-facing services follow ADR-0408 and ADR-0409 (2026-12-07)

Four follow-ups of #2498 and #2549. **Graph read boundary (#2551):** the
bounded graph services, the node viewer, the process tools and the kernel's
`query_knowledge_graph` read the turn's graph read boundary, shield and privacy
handle from the kernel's record of the agent turn, which the memory binding now
also writes, instead of the turn scope a plugin can run code under; a boundary
only in a scope is none (ADR-0044, fail closed), a scope may add a shield but
never lift one. **`agentEnvelope@1` (#2550):** a
system module gets the `chatAgent@1` facade for the agent, never the kernel
agent; the user comes from the kernel, the module's scope identity and
`fastLaneCall` are not taken. The facade now starts the kernel stream at its
first advance, so the canvas helper's `canvasSentinelSink`, set right after
`chatStream` returns, reaches the turn again (lost on the `chatAgent@1` path
since #2549). **`routinesIntegration@1` (#2552):** handed out per calling
plugin; routine turns, proactive senders, delivery refs and card actions are
refused unless the caller is a channel plugin holding the channel (`web` and
`http` are the kernel's). A holding channel plugin keeps stating
`canTargetOthers`, as documented; no other plugin can.
**`graphPool` (#2527):** a plugin that is not bundled borrows it as a facade
(`query`, `connect`; a client with `query`, `release`, closed after
`release`) instead of a Proxy with hidden members; the model gateway wrappers were checked and wrap provider
plugins' objects only. No plugin-api or channel-sdk type changes; the Hub
plugins that use these services use only the members that remain.
