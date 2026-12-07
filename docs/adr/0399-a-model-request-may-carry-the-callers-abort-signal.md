# 0399 — A model request may carry the caller's abort signal, and an adapter cancels the vendor request with it

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** Core
- **Supersedes:** –

## Context and Problem Statement

`LlmRequest` (`@idaria/llm-provider-api`, [ADR-0083](0083-neutral-llm-contract-and-wire-format-adapters.md))
had no way to say "nobody waits for this any more". A caller with a deadline raced the call
against a timer (`Promise.race`), stopped waiting, and the vendor request ran on, with the
SDK's retries on top, and was billed in full. The workforce planner (#2460) sends up to two
long calls per request; an abandoned plan kept costing tokens. How does a caller cancel a
model request it no longer needs?

## Decision Drivers

- An abandoned call should stop costing tokens where the vendor transport allows it.
- The contract stays SDK-free and has no runtime dependencies; third-party provider plugins
  compile against it.
- Adding the field must not break an adapter that does not know it.

## Considered Options

- **A — An optional `signal` on `LlmRequest`, a best-effort hint the adapter hands to its transport**
- **B — A `cancel()` handle returned next to the promise**
- **C — Keep timeouts in the callers only**

## Decision Outcome

Chosen option: **A**.

1. `LlmRequest.signal?: LlmAbortSignal` is optional and additive. `LlmAbortSignal` is the part
   of a WHATWG `AbortSignal` the contract relies on (`aborted`, `reason`, add/remove an
   `abort` listener), declared in the package because it carries no DOM or Node types. Every
   `AbortSignal` satisfies it.
2. An adapter that can cancel passes the caller's object unchanged to its transport: the
   Anthropic and OpenAI SDKs as the request option `signal` (which also ends their retries),
   the Responses adapter to `fetch`; the subscription-CLI provider (`claudeCliAdapter.ts`) ends
   its process. The signal is never part of the request body.
3. It is a hint like the others in [ADR-0085](0085-request-hints-degrade-in-the-adapter.md):
   an adapter without a way to cancel ignores it and never errors. A caller that must stop
   waiting therefore keeps its own bound (race or deadline); the signal only saves the cost.
4. A wrapper that forwards requests (usage tracking, gateway) passes the field through.
   Admission is unchanged: the model gateway still refuses a call whose execution context
   was cancelled ([ADR-0165](0165-model-gateway-is-an-admission-check-per-adapter.md)); the
   signal covers the call already admitted.

### Consequences

- 🟢 **Good:** an abandoned workforce plan stops its vendor request and the SDK's retries.
- 🟢 **Good:** any caller with a turn, job or client lifetime can pass the same signal.
- 🔴 **Bad:** whether a request was really cancelled depends on the adapter; plugin providers
  that ignore the field keep billing until the vendor finishes.
- 🔴 **Bad:** an aborted call records no usage row, although the vendor may bill what it
  processed until the abort; the ledger can show a little less than the invoice.
- ⚪ **Neutral:** the package version stays `0.1.0` (private, not bumped for additive fields).

## Pros and Cons of the Options

### A — Optional signal

- 🟢 Standard shape every runtime and SDK already accepts.
- 🔴 Best effort only.

### B — Cancel handle

- 🟢 Explicit.
- 🔴 Changes the return type of `complete`/`stream`; every adapter and caller breaks.

### C — Timeouts in callers only

- 🟢 No contract change.
- 🔴 The vendor request keeps running and is billed.

## More Information

Issue #2460 item 8. Code: `middleware/packages/llm-provider-api/src/types.ts`,
`llm-adapter-anthropic/src/anthropicProvider.ts` (`toRequestOptions`),
`llm-adapter-openai/src/openaiProvider.ts`, `llm-adapter-openai-responses/src/responsesProvider.ts`;
first caller `middleware/src/workforce/workforcePlanModel.ts` ([ADR-0400](0400-a-workforce-plan-shows-every-change-and-bounds-its-cost.md)).
