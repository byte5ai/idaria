### Fixed — the remaining writers of kernel turn state are boot handles (2026-12-09)

Follow-up of ADR 0442 rule 12 (#2716), recorded as rule 14 of the ADR 0442 addendum.

- **Boot handles instead of package exports.** The writers of the agent-turn record, the
  acting agent, the stated run audience, the web session's account, the channel attestation,
  the seeded trigger discretion, the routed sender, the dispatch caller, the answer record
  gate, the MCP connect-prompt recorder, the per-server MCP sets, the plugin sandbox scope,
  the upload-ingest runners, the tool access authority, the MCP input replayer and the
  dataset key fallback are no longer exports of the `@idaria/orchestrator` index. Each opens
  through an installer with one named slot per holder (`consumerHandles`,
  `packages/harness-orchestrator/src/bootHandles.ts`); the holder takes its slot when its
  module loads, a second take throws. The kernel's holders load statically with
  `src/index.ts`, which also closes each installer's `kernel` slot (`closeKernelSlots`,
  `src/platform/bootHandles.ts`) and takes the three single setters. The test seam
  `resetSharedMcpInputWiring` is gone; the replayer's handle unwires with `undefined`.
  An exported holder still writes what its caller hands it (ADR 0442 rule 14, accepted
  residual, follow-up #2722).
- **Tool call context from the record.** `currentToolCallContext()` reads the in-process
  turn's tool call context from the kernel's agent-turn record instead of the turn scope's
  copy.
- **Tests.** `test/_helpers/kernelBootHandles.ts` (`dist`) and `kernelBootHandlesSrc.ts`
  (`src`) take the `kernel` slots and export the writers under their former names;
  `test/kernelStateBootHandles.test.ts` asserts that every slot is taken after boot.

No migration, no new ENV variable, no plugin-api or channel-sdk change: the removed names were
kernel-internal exports of `@idaria/orchestrator`, not part of the plugin contract.
