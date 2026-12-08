# 0414 — An LLM-free canvas answer is not a recorded turn; only the kernel records turns

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** idaria maintainers; ADR sweep of 2026-12-08 (drift between ADR-0074 and the
  canvas helper, byte5ai/idaria-ui-support#11)
- **Supersedes:** [ADR-0074](0074-fast-lane-one-triage-deterministic-query-any-miss-falls-back.md)
  in part: its "Hit" rule (the answer is recorded through the session logger, with an empty
  masked view under a Privacy Shield) holds for the kernel's fast-lane wrapper only. It does not
  hold for the canvas, which ADR-0074 describes as "the same service through its own composer".

## Context and Problem Statement

ADR-0074 says a fast-lane hit is streamed as `text_delta` + `done` and recorded as a turn
through the session logger. The kernel wrapper does that (`fastPathAgent.ts`, `record`). The
wrapper never takes a canvas turn (`passThroughReason` returns `canvas`); the canvas helper
(`@idaria/ui-orchestrator`, a system module in `byte5ai/idaria-ui-support`) answers those
itself and has four LLM-free answers: a fast-path hit, row details, a recipe variant and a
learned in-place plan.

The helper used to record these by reading `sessionLogger` off the `chatAgent@1` bundle, a
member the SDK contract never named. Since ADR-0302 (#2324, 2026-11-27) a plugin gets only the
guarded `agent` of the bundle, and since ADR-0408 (#2498) the service is a facade with exactly
its contract's members. The recording has done nothing since then; ui-orchestrator 0.6.2
(ui-support#12) removed the dead code. No ADR states what the canvas records.

Is an LLM-free canvas answer a turn of the agent's record, and who would write it?

## Decision Drivers

- ADR-0302, ADR-0408 and ADR-0409 stay closed: a plugin gets no session logger, no store and no
  way to write a turn into a session.
- No new published plugin contract for a gap that is not a defect.
- Under a Privacy Shield no stored copy of the rows may reach a model (the aim of ADR-0074's
  empty masked view).
- What goes into an agent's transcript and recall is text the kernel's gates have seen.

## Considered Options

- **A — Not a recorded turn.** The code as it is: the helper shows the answer and records
  nothing; the kernel records only turns its own agent ran.
- **B — The kernel records a handed turn.** The dispatcher, which handed the turn to the
  helper, writes a session-log entry from the helper's `done` event when it carries no `turnId`.
- **C — A recording contract for system modules** (for example `turnRecord@1` in plugin-api):
  the helper states question and answer, the kernel fixes scope, agent and user.

## Decision Outcome

Chosen option: **A**, because nothing is stored that a shield would have to protect, no
boundary of ADR-0302/0408/0409 is reopened, and what is lost is convenience, not safety.

1. **Only the kernel records turns.** A turn enters the session log (transcript, graph turn,
   chat mirror) from code of the agent runtime alone (`@idaria/orchestrator`): the
   orchestrator's own turn paths and the fast-lane wrapper (`wrapChatAgentWithFastPath`), which
   sits below the `chatAgent@1` facade. The `SessionLogger` is built in `buildOrchestrator.ts`
   and stays on the kernel's bundle; no plugin-facing service offers recording.
2. **ADR-0074's "Hit" rule is the wrapper's.** For every non-canvas channel it holds unchanged:
   recorded through `logSession`, empty masked view and `unprotected: false` under a shield.
3. **An LLM-free canvas answer is a view, not a turn of the record.** The helper streams its
   surface events, `text_delta` and `done` (`toolCalls`, `iterations: 0`, no `turnId`). Nothing
   is written to `/memories/sessions/<scope>/`, no graph turn is ingested, no capture job runs.
   The reads behind it still run inside the addressed agent's envelope: `ctx.tools.invoke` for
   the turn's agent (ADR-0393), in the turn the dispatcher handed out (ADR-0409, rule 4).
4. **A canvas turn the helper passes to the agent is recorded as any turn**, by the
   orchestrator, in the scope and for the user the kernel set.
5. **Recording later is a kernel change with its own ADR**, in the shape of option B, not C:
   the kernel writes the record for the turn it handed out, with its own scope, agent and user.
   That record must first settle how helper-written prose passes the checks an agent's answer
   passes before it becomes recall material (identity guard, discretion labels); this is why B
   is not done here.

### Consequences

- 🟢 **Good:** The shield aim of ADR-0074 is met without a masked view: no stored turn, so no
  capture decorator can send rows or the summary to a model.
- 🟢 **Good:** The facades of ADR-0408 and the identity rules of ADR-0409 need no exception for
  the canvas helper.
- 🔴 **Bad:** A later agent turn in the same canvas session does not find the LLM-free answers
  in its recall tail (`CANVAS_RECALL_TAIL_TURNS`, 2 turns). It knows the canvas only through the
  live tree the canvas sends (`ChatTurnInput.canvasState`) and a row target (`target`).
- 🔴 **Bad:** These answers leave no transcript line and no graph turn: session history, memory
  capture and an operator reading the session files do not see them. What remains is the log
  line (`[fast-path] hit channel=canvas …`, `[ui-orchestrator] learned-plan hit …`).
- 🔴 **Bad:** Channels differ: the same question is a recorded turn in the web chat and an
  unrecorded view on the canvas.
- ⚪ **Neutral:** `done` of such an answer carries no `turnId`. The canvas wire never sent the
  kernel's turn id (`turn_complete.forTurn` is the canvas' own id), so no client changes.
- ⚪ **Neutral:** The comment in `fastPathAgent.ts` ("Canvas turns are the canvas
  orchestrator's") stays correct; no code changes with this record.

## Pros and Cons of the Options

### A — Not a recorded turn

- 🟢 No code, no contract, no stored data.
- 🔴 Follow-up context and history miss these answers.

### B — The kernel records a handed turn

- 🟢 No plugin contract; scope, agent and user are the kernel's (`handedTurn.ts`).
- 🔴 The answer text is the helper's. It would enter the agent's transcript and recall without
  the identity guard and without discretion labels unless the dispatcher gains those gates.
- 🔴 An action turn has no user text; the kernel would have to invent the transcript line the
  helper used to supply (`label`, `ask`).

### C — A recording contract for system modules

- 🟢 The helper can word the transcript line.
- 🔴 A new published contract, and the first service through which a plugin writes into an
  agent's record: the direction ADR-0302, ADR-0408 and ADR-0409 closed.

## More Information

- Related: [ADR-0074](0074-fast-lane-one-triage-deterministic-query-any-miss-falls-back.md)
  (fast lane), [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md)
  (a plugin gets only the guarded `agent`),
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md) (facades; notes the
  helper's read of a member beyond `{ agent }`),
  [ADR-0409](0409-a-turns-identity-is-the-kernels.md) (handed turn),
  [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) (tool reads for the agent),
  ADR-0012, ADR-0021.
- Code: `middleware/packages/harness-orchestrator/src/fastPathAgent.ts` (`passThroughReason`,
  `record`), `.../src/buildOrchestrator.ts` (`logSession`; the kernel bundle
  `{ agent, raw, sessionLogger, chatSessionStore }`), `.../src/sessionLogger.ts`,
  `middleware/src/channels/pluginServiceFacades.ts`,
  `middleware/src/channels/orchestratorDispatcher.ts` (hands the canvas turn to the helper).
- Plugin: `byte5ai/idaria-ui-support`, `packages/ui-orchestrator` 0.6.2 (commit `7f3920a`):
  `src/skeletonTurn.ts`, `src/canvasTurn.ts` (the four hit sites), removed
  `src/recordCanvasTurn.ts`.
- Tests: `middleware/test/fastPathChatTriage.test.ts` (wrapper records, empty masked view;
  canvas turns are never triaged), `middleware/test/pluginServiceFacades.test.ts`.
