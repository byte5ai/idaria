# 0404 — A non-streamed turn fails with a reference and reports committed tools

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Marcel Wege (owner, chose "one core change with an ADR" on 2026-12-07);
  idaria maintainers. Traces to byte5ai/idaria-channel-teams#1, #641 (reference), #506 and
  #1094 (degraded terminal).
- **Supersedes:** none; extends
  [ADR-0072](0072-chat-stream-events-done-is-authoritative.md) (its terminal rule now holds for
  `chat()` as well) and adds one entry to the registry of
  [ADR-0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md).

## Context and Problem Statement

`ChatAgent` has two entry points. `chatStream()` ends a turn in `done` or `error`; since #641 an
`error` carries the turn id as `correlationId`, and since #506/#1094 a turn that throws after a
tool call committed ends in `done` with `degraded`, `committedTools` and the same id (ADR-0072).
`chat()` has none of this: `Orchestrator.chat()` awaits `runTurn()`, and anything but a blocked
prompt mask or an unavailable model leaves it as the original exception, with no reference and
whether or not a tool had already run.

All six channel plugins call `chat()` and none calls `chatStream()` (Teams, Slack, Discord,
Telegram, WhatsApp, iMessage, checked on their `main` on 2026-12-07). So does the kernel for
consultations, triggers, routines, workflow steps and the non-streamed API route. For these
callers the case #506 was opened for still exists: an action ran, the person reads "failed", and
a repeat runs it twice. The Teams plugin can only say "the state is unconfirmed" for every
failure (its #1), and has no reference to show.

What does `chat()` promise when a turn does not end in an answer, and how may a channel show it?

## Decision Drivers

- One meaning of "failed" and "incomplete" on both paths (ADR-0072).
- A committed side effect is never reported as a failed turn.
- Published channel plugins keep working on the new kernel without a change, and a plugin built
  against the new SDK loads and behaves sensibly on an older kernel.
- Nothing of the original failure (provider text, stack, ids, URLs) reaches a person, also not
  through an adapter that is careless with an error object.
- A failed turn stays loud for every caller (spec 2042 INV-7); kernel callers that retry or fail
  a step on a throw keep doing so.
- Every decoration is declared with its justification (ADR-0021, spec 2042 §5.14).

## Considered Options

Three choices, each with its alternatives.

**1 — How `chat()` reports a failed turn (nothing committed)**

- **1A — It rejects with a typed error exported by the channel SDK,** carrying the reference
  and a stage.
- **1B — It resolves with an error variant of `SemanticAnswer`** (a `system` notice with the
  reference), and never rejects.
- **1C — It keeps rejecting with the original error;** the reference is attached as a property.

**2 — How `chat()` reports a turn that threw after a tool call committed**

- **2A — It resolves with a degraded `SemanticAnswer`:** the turn-incomplete notice as `text`,
  plus `degraded`, `committedTools`, `correlationId`.
- **2B — It rejects with the typed error of 1A,** which then lists the committed tools.
- **2C — Channels move to `chatStream()`** and read the existing `done`.

**3 — How a channel may show the stage and the reference**

- **3A — A new registry entry `turn_error_details`.**
- **3B — A wider purpose for `answer_details`.**
- **3C — No element;** the notice text is all there is.

## Decision Outcome

Chosen: **1A, 2A and 3A.** A turn through `chat()` ends in exactly one of three ways, the same
three the stream has.

| Outcome | `chatStream()` (ADR-0072) | `chat()` (this record) |
|---|---|---|
| Answer | `done` | resolves with a `SemanticAnswer` |
| A tool call committed, a later step threw | `done` with `degraded`, `committedTools`, `correlationId` | resolves with a `SemanticAnswer` with `degraded`, `committedTools`, `correlationId` |
| Failed, nothing committed | `error` with `correlationId`, now also `stage` | rejects with `ChatTurnError` (`correlationId`, `stage`) |

**1A — a failed turn rejects with `ChatTurnError`.**

- `@idaria/channel-sdk` exports `ChatTurnError`, `isChatTurnError`, `CHAT_TURN_ERROR_CODE` and
  `ChatTurnErrorStage` (`chatTurnError.ts`). The error carries `code`
  (`'idaria.chat_turn_error'`, the brand), `correlationId` (the turn id of #641, the value the
  kernel's `turn failed` log line quotes; absent only when the turn had no id yet) and `stage`.
- `stage` is a closed set the kernel derives from the place and class of the failure, never
  from message text: `model` (the provider call failed), `limit` (the turn hit one of its own
  bounds, ADR-0079), `internal` (anything else). Values may be added in a minor version; an
  adapter shows its `internal` wording for one it does not know. The stream's `error` event
  gets the same optional `stage`.
- **The surface of the error is safe.** `message` is a fixed English sentence with stage and
  reference and holds no text of the original failure. The original is `cause`, for logs only.
  The kernel logs it once, with the reference, as the stream path does.
- **It means nothing committed.** The kernel throws it only when the turn recorded no committed
  tool call. An adapter may say that no action of the request was completed. It must not say
  that nothing changed: a tool call that itself failed has an unknown outcome (ADR-0078).
- It is thrown where the turn is run (`Orchestrator.runTurn`), so every wrapper and every kernel
  caller of `chat()` and `runTurn()` gets the same error. Errors the kernel catches by class to
  steer a request (`ToolReplayAbortError`, a blocked prompt mask, an unavailable primary model)
  are not wrapped and keep their handling.
- Rejected, not returned (1B), because a throw is what every caller already treats as a failed
  turn: channels post their notice as `system`, a workflow step fails, a trigger records a
  failed firing, the API route answers an error status. A returned error variant would be read
  as a result by every caller that does not know the field.

**2A — a degraded turn resolves, with the truth in the fields and in the text.**

- The non-streamed tool loop records committed tools as the streamed loop does (distinct tool
  ids in first-commit order). When the turn throws after one committed, `runTurn()` returns a
  result with `degraded: true`, `committedTools`, `correlationId` and the language-free
  `<turn-incomplete …>` marker as its answer; that marker is what the session log stores.
  `chat()` expands it to `composeTurnIncompleteText` in the turn's notice language (ADR-0332),
  exactly as `expandDegradedDoneEvent` does, with the same exception for an answer Privacy
  Shield v4 already rendered. `toSemanticAnswer` forwards the three fields.
- A channel that ignores the fields still shows the notice, which names the tools and the
  reference. This is what fixes #506 for every published channel plugin without a release.
- **Rules for callers.** A caller that retries failed turns does not retry a degraded one. A
  caller that uses the answer as a result (a workflow step, a consultation, a trigger delivery,
  the API route) reads `degraded` and does not treat the notice as a result.

**3A — `turn_error_details` is a declared decoration.**

- Registry entry: kind `details`, justification `next_action` (copy the reference for support
  and see what already ran before repeating), channels `['teams']`. Another channel is added
  to the list when it renders the element; that needs no new record.
- **What the element may contain:** the stage as a localized label, the reference, the time,
  and for a degraded turn the committed tool ids. **Never:** the message, stack or `cause` of
  the failure, a provider or host name, a URL, tool inputs or outputs, any id other than the
  reference.
- Channel parity holds: the notice text carries the reference in every channel, so the element
  adds convenience and no information. A failed turn's notice is posted as `system` (INV-7); a
  degraded turn's notice is the answer of the agent whose turn it was, as on the stream.

**Compatibility (additive; channel SDK 0.3.27).** The SDK is below 1.0 and its in-repo peers
pin `^0.3.0`, so the additive step is 0.3.27, as for every earlier additive change.

| Combination | Behaviour |
|---|---|
| Published plugin, new kernel, turn failed | It catches a throw as before and posts its own notice. A plugin that prints `err.message` now prints the fixed sentence with the reference, no internal text. |
| Published plugin, new kernel, tool committed then throw | It renders the returned notice as an answer. Before, it reported a failure. |
| New plugin, older kernel | No `degraded` field ever arrives; a throw carries no brand. The plugin logs it and posts its fixed "state unconfirmed, check before repeating" notice, without a details element. |
| New plugin, new kernel | Reference and stage in the notice; details element where declared; "no action was completed" for a failure, the list of tools for a degraded turn. |

**Feature detection.** A channel plugin resolves the SDK from the kernel it runs in, and
`compat.core` counts plugin-api versions, so a floor cannot express this change. Therefore:
data is detected by shape (`degraded` on the answer; the `code` brand on a caught value, never
`instanceof`, the rule ADR-0078 set for `ToolRefusalError`); a plugin that must load on an older
kernel imports the types with `import type` and checks the brand itself; a newer *value* export
is read through a namespace import and tested with `typeof`, because a missing named import
fails when the plugin is linked (ADR-0135: optional means feature-detected).

### Consequences

- 🟢 **Good:** #506 is closed for all six channels and for the kernel's own `chat()` callers,
  without a plugin release.
- 🟢 **Good:** A failure in any channel can be found in the log by a token the person can
  quote, and an adapter can stop saying "unconfirmed" when the kernel knows nothing ran.
- 🟢 **Good:** An older plugin that showed `err.message` to people stops leaking internal text.
- 🔴 **Bad:** Kernel code and tests that match on the message of an error thrown out of a turn
  must read `cause` instead. Operator-facing records that stored that message (a failed
  workflow step, a failed firing) now store the fixed sentence with the reference unless they
  read `cause`.
- 🔴 **Bad:** A caller of `chat()` that ignores `degraded` takes a notice for a result. This is
  the cost ADR-0072 already accepted for the stream; here it replaces a thrown error, so every
  kernel caller has to be visited once.
- 🔴 **Bad:** "Committed" means the tool call returned without an error. A read-only call
  counts, so a degraded notice can name a tool that changed nothing (accepted in #506, kept).
- ⚪ **Neutral:** A failure outside the turn (routing, a wrapper around the agent) stays an
  unbranded throw; adapters keep their fallback notice for it.
- ⚪ **Neutral:** The stream's `error.message` still carries the thrown text. Web chat and API
  clients receive it today; replacing it is a separate change.

## Pros and Cons of the Options

### 1A — typed error from the channel SDK

- 🟢 Every caller's failure handling keeps working; the reference rides the one object they
  already catch.
- 🟢 The brand survives module copies; the fixed message makes a careless adapter harmless.
- 🔴 The message of the original error moves to `cause`.

### 1B — error variant of `SemanticAnswer`

- 🟢 Published plugins would show a kernel-worded notice with the reference at once.
- 🔴 A failure becomes a value: workflow steps, triggers, consultations and the API route would
  take it for an answer until each learns the field. Fail loud becomes fail quiet.
- 🔴 Plugins store, log and post-process answers (choice memory, history); an error would run
  through all of that.

### 1C — original error with an attached property

- 🟢 Smallest change.
- 🔴 Mutates foreign error objects; the message stays internal text, so nothing protects a
  person from an adapter that prints it; no stage.

### 2A — degraded `SemanticAnswer`

- 🟢 Same shape and wording as the stream; works in published plugins unchanged.
- 🔴 Callers that use the answer as a result must read the flag.

### 2B — typed error that lists committed tools

- 🟢 One failure shape.
- 🔴 It is the bug: a throw is retried and the committed call runs again. Published plugins
  would keep saying "failed".

### 2C — channels move to `chatStream()`

- 🟢 No new contract.
- 🔴 Six plugins rewrite their turn handling, the largest one first; the kernel's own `chat()`
  callers stay broken.

### 3A — new entry `turn_error_details`

- 🟢 One purpose per entry; admitted and switched per channel on its own.
- 🔴 One more id in the registry and in the reviewed list of its test.

### 3B — wider `answer_details`

- 🟢 No new id.
- 🔴 `answer_details` is the provenance of an answer that exists (speaker, verification,
  receipt). A failed turn has none, and one admission would then cover two unrelated elements.

### 3C — no element

- 🟢 Nothing to render.
- 🔴 The reference sits in running text, hard to copy in Teams; the stage has no place.

## More Information

- Contract types: `middleware/packages/harness-channel-sdk/src/chatTurnError.ts`,
  `outgoing.ts` (`SemanticAnswer.degraded`), `chatAgent.ts` (`ChatTurnResult.degraded`,
  `error.stage`), `decorations.ts` (`turn_error_details`).
- Kernel: `middleware/packages/harness-orchestrator/src/orchestrator.ts` (`chat`, `runTurn`,
  the non-streamed tool loop; the streamed catch block is the model), `toSemanticAnswer.ts`.
- Tests: both paths share one table of cases (answer, degraded, failed per stage) in
  `middleware/test/orchestrator/`; `committedToolReporting.test.ts` and
  `turnErrorCorrelation.test.ts` cover the stream today. `middleware/test/decorationRegistry.test.ts`
  holds the reviewed list of ids.
- First consumer: byte5ai/idaria-channel-teams#1.
- Related: ADR-0072, ADR-0021, ADR-0075, ADR-0078, ADR-0079, ADR-0135, ADR-0332, ADR-0371;
  spec 2042 §5.14 and INV-7.
