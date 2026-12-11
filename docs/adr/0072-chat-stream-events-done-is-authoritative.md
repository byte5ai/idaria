# 0072 — Chat stream: `text_delta` is a preview, `done` is authoritative, new fields are additive

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main; the single rules
  trace to #506/#1094, #1105/#1097, #1500, #641, #643/#644)
- **Replaces:** —

## Context

Every chat turn streams events that the web UI, the public NDJSON API, the channel plugins and
several kernel wrappers (fact check, identity guard, fast lane) consume or re-emit. Several things
can make the final answer differ from the streamed text: a server-side privacy render, the
fact check withholding the answer, the identity guard stopping mid-answer, a folded AI disclosure.
Old clients and channel plugins must keep working when the kernel adds information, a wrapper that
holds events must not leak content through an event it does not understand, and a committed side
effect must never be reported as a failed turn.

What may a consumer of the stream rely on?

## Considered Options

- **A — Preview deltas plus one authoritative terminal `done`:** additive optional fields, and a
  degraded `done` instead of `error` after committed tool calls.
- **B — Deltas are the answer, corrections arrive as further events:** simplest client; lost
  because a withheld or rendered answer cannot be expressed without un-sending text.
- **C — A new event type per concern** (disclosure, verdict, receipt, provenance): narrow events;
  lost because every new type is content a holding wrapper must classify, and old NDJSON clients
  see unknown lines.

## Decision

Chosen option: **A**, because it is backward compatible and gives every consumer one place to
read the truth, while wrappers can replace, hold or withhold an answer without a protocol change.

`text_delta` is only a preview; the `done` event carries the answer that counts, and says why it
can differ from the preview (a privacy render, a fact-check block) or that it is not a result at
all. A preview can be taken back by `text_retract`, which carries no text, so a holding wrapper
leaks nothing. A turn ends in `done` or `error`; a turn that fails after at least one tool call
committed ends in a degraded `done` naming the committed tools, because reporting a committed
call as failed makes the next turn re-invoke it. New information is an optional field of `done`
rather than a new event type where the terminal is the natural carrier, interactive cards
included. Liveness events carry no model or tool output, and a wrapper that holds content passes
only a closed allowlist of them, so a later event type is held by default
([ADR-0070](0070-answer-verifier-evidence-bound-verdicts-and-enforce-delivery-gate.md)). Helper
traffic is surfaced keyed by its parent call, so a long helper call is not a black box.

## Consequences

- 🟢 **Good:** Wrappers can replace, hold or withhold an answer without a protocol change.
- 🟢 **Good:** A partially executed turn tells the client what did happen.
- 🔴 **Bad (accepted residual):** Two sources of text a client must reconcile: a client that only
  concatenates `text_delta` shows wrong text on a render, a withhold or a retract. Every consumer
  must handle `done.answer`.
- 🔴 **Bad (accepted residual):** `done` has become a wide object; its fields are documented only
  in the type.
- 🔴 **Bad (accepted residual):** A client that ignores `degraded` renders an unanswered question
  as a success.

## Rules

The rules that implement this decision: [CHN-20](../areas/channels-adapters.md#chn-20),
[TRN-6](../areas/turn-pipeline.md#trn-6).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
