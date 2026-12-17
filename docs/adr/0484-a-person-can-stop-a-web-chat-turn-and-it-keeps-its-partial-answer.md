# 0484 — A person can stop a web chat turn on the server, and the stopped turn keeps its partial answer

- **Date:** 2026-12-17
- **Deciders:** idaria maintainers (issues #3172, #3173)
- **Replaces:** a Stop button that only closed the browser's connection

## Context

The web chat's Stop button only closed the browser's connection. The kernel keeps a turn running when the
connection closes, on purpose, so a reload does not lose the answer; Stop therefore stopped nothing: model and tool
calls kept running and a requested routine was still created. The answer that arrived later was mirrored into the
chat as a second copy of the question, then dropped by the next message, while the agent's memory kept it. How does
a person stop a turn, and what does the stopped turn leave behind?

## Considered Options

- **A — A stop request to the kernel ends the turn; the turn keeps the text shown until the stop, marked as
  stopped, in the chat and in memory.**
- **B — A closed connection ends the turn:** lost, because a reload or a closed tab would lose an answer the person
  still wants.
- **C — A stopped turn leaves nothing:** lost, because tools may already have run; dropping the turn would hide from
  the agent what it did, and the chat and memory would disagree again.
- **D — A stopped turn fails like an error:** lost, because the next turn would repeat tools that already ran, as
  for a degraded turn.

## Decision

Chosen option: **A**, because it is the only option that stops the work, keeps a reload harmless and gives the
chat and the agent the same account of the turn.

The web chat asks the kernel to stop the chat's running turn. From then on no model call and no tool call starts;
the running model request is cancelled, and a tool that was already running counts as possibly run. The turn ends
normally, marked as stopped, with the text the person saw. The chat shows that text with a note that it was
stopped; the agent's memory keeps the same text with a note naming the tools that ran or may have run. A stopped
turn is neither a failure nor a degraded turn, and the fact check does not judge it: no model call may follow a
stop. The identity guard still checks the stopped text before it goes out, because it protects who speaks; it may
ask its judge, which starts no turn step. Where the fact check holds text until its verdict, the stopped answer is empty, so no unchecked text is
released. Resetting a chat stops a turn still running in it before the chat is cleared. Any other reason a turn
is cut short, such as a routine's time limit, still fails the turn.

## Consequences

- 🟢 **Good:** Stop stops: no further model or tool call, no routine created after the stop.
- 🟢 **Good:** The chat and the memory hold the same stopped answer; the question appears once.
- 🔴 **Bad (accepted residual):** A tool already running at the stop may still complete its side effect; the
  stopped answer names it as possibly run.
- 🔴 **Bad (accepted residual):** The running turns are known per kernel process. With several instances a stop
  reaches only the instance that runs the turn, as for steering; elsewhere the browser falls back to closing its
  connection and the turn runs on.
- 🔴 **Bad (accepted residual):** When the browser falls back to closing its connection, its "Aborted." can win in
  the chat while memory keeps the stopped text.
- ⚪ **Neutral:** A connection that closes without a stop keeps the turn running, as before.

## Rules

The rules that implement this decision: [TRN-77](../areas/turn-pipeline-origin.md#trn-77),
[CHN-46](../areas/channels-turns.md#chn-46), [WUI-38](../areas/web-ui-chat.md#wui-38),
[TRN-5](../areas/turn-pipeline.md#trn-5).

## Changes
