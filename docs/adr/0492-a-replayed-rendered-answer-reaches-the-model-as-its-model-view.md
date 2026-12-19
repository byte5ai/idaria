# 0492 — A replayed server-rendered answer reaches the model as its model view

- **Date:** 2026-12-18
- **Deciders:** Owner (byte5)
- **Replaces:** the free-text mask as the only protection of an answer a channel replays

## Context

Under the Privacy Shield a tool result reaches the model as a digest with its free-text fields
masked, and the answer is rendered on the server from the real rows
([ADR 0094](0094-privacy-shield-data-plane-boundary.md)). The person reads the real values; the
model never does. A channel that keeps a chat's history itself stores the answer it delivered,
so after a rendered turn it replays the rendered table. The kernel masks every replayed answer
([PRV-7](../areas/privacy-shield.md#prv-7)), but that mask finds identity shapes, names and the
administrator's terms; dates, amounts, titles, URLs and excerpts stay by design. On the next turn
the model read in clear what the digest had hidden and repeated it in an answer that was stored
and recalled in other chats. The web chat was not affected: its history is the kernel's stored
turn, which holds the model's own text. How does a value the shield hid stay hidden when a
channel hands the delivered answer back?

## Considered Options

- **A — The kernel remembers the model view of every rendered answer and puts it in place of the
  delivered text on replay:** the shield already produces, for every render, the same answer as
  the model may see it (prose, labels and clear cells, every masked cell as a placeholder).
- **B — The answer carries a second text for the history, and channels store that one:** a clean
  contract, but every installed channel plugin keeps leaking until it is updated, and the kernel
  cannot tell which channel follows it; lost as the only protection.
- **C — The kernel ignores the answers a channel replays and reads its own stored turns:** a
  channel's history holds what the kernel's does not (other agents' answers, notes on files that
  did not arrive) and has its own depth and reset; lost.
- **D — Mask the rendered values wherever they occur in a replayed answer:** an escaped cell is
  missed, and a short value ("66") is struck from every sentence that holds it; lost.
- **E — Widen the free-text mask to dates, amounts and free text:** it cannot know which text
  came from a masked column; lost.

## Decision

Chosen option: **A**, because it holds for every channel as installed, needs no detector and
shows the model exactly what the shield decided it may see.

When a turn hands out a server-rendered answer, the kernel keeps what a model may read of it. A
replayed answer is compared with the rendered answers of its chat: the delivered text is replaced
by the model view wherever it stands, and where a channel changed the text, each line that
carries a hidden value is replaced on its own. This happens before the free-text mask, on the
in-process runtime and on the subscription CLI, with or without a shield on the replaying turn.
The classifier that decides whether a message opens a new topic gets the previous answer the same
way. The record lives in memory, like the chat histories of the channels that replay, and is
bounded per chat and overall.

## Consequences

- 🟢 **Good:** A follow-up question in a messenger is answered like in the web chat: the agent
  says it cannot see the values, or fetches them again.
- 🟢 **Good:** Values only the rendered table held no longer reach stored turns and recall.
- 🔴 **Bad (accepted residual):** The record ends with the process. A channel that keeps its
  history beyond a restart replays earlier rendered answers unrecognized.
- 🔴 **Bad (accepted residual):** A channel that rewrites the lines of an answer before it stores
  it (not only adds lines) is not recognized, nor is a rendered answer older than the record
  keeps (twenty per chat, a thousand chats).
- 🔴 **Bad (accepted residual):** Turns stored before this change keep the values a model read on
  a follow-up turn; recall can return them.

## Rules

The rules that implement this decision: [PRV-69](../areas/privacy-runtime.md#prv-69).

## Changes
