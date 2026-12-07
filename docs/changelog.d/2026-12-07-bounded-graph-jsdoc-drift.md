### Docs — bounded graph service comments match the code (2026-12-07)

Comments only, no behaviour or type change, no `plugin-api` version bump (#2485). The JSDoc on
`ctx.knowledgeGraph` / `KnowledgeGraphAccessor` said reads pass through unchanged and a provider
was needed for presence: reads are held to the turn's graph read boundary and the provider is
resolved lazily. The JSDoc on `GraphServiceRefusedError` listed `memoryStore@1` paths: those throw
`MemoryPathError`. The `turnContext` comment called an empty boundary box unrestricted: plugin turn
reads throw `no-boundary` there.

Published `@idaria/plugin-api` changelog entries stay as written. Three statements in them describe
an earlier state:

- 1.96.0, "inside a turn whose boundary is not bound yet they see nothing": the
  `ctx.knowledgeGraph` reads throw `GraphServiceRefusedError` (`no-boundary`) there too (ADR-0044).
- 1.96.0, "`core/audit` [is] read-only": through `memoryStore@1` all of `core` is read-only, and a
  plugin changes only the top-level trees it declares and owns (ADR-0256).
- 1.98.0, a plugin declaring no entity systems "still writes through the service during the
  transition": the transition ended, it writes no entities or facts (ADR-0169).
