### Changed — boilerplate package contract matches the kernel (2026-12-14)

The capability plugin guide (`kernel/assets/boilerplate/integration/CLAUDE.md`) had fallen behind
the kernel. Its point 8 claimed that unions, intersections, records and tuples fall back to `{}`.
It now has a conversion table that shows what `z.toJSONSchema` makes of each Zod type. The
`verifyConnection` example now builds without `@idaria/plugin-api`, which point 1 forbids: it
declares the verdict type and the HTTP rule of `classifyHttpAuthFailure` locally. The `types.ts`
of both boilerplates no longer suggests a peer import of `@idaria/plugin-api`. Both guides now
state the input rule of `adminDirectSend@1`: neither the recipient nor the text may come from a
model or an agent step (PLG-85, #2807). `npm run check:integration-md` now runs in the kernel CI
job (PLG-38, PLG-39, #2794).
