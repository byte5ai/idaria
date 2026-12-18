# 0493 — A web chat id is used once: its first turn stores the chat, a deleted id stays deleted

- **Date:** 2026-12-18
- **Deciders:** kernel maintainers (proposed in #3186 and #3170)
- **Replaces:** "a chat id without a stored chat is free for everyone" in the web chat's access check

## Context

A web chat has an owner and is pinned to one agent, and both lived only in the stored chat. The
kernel stored a chat only when the browser saved it, and treated every id without a stored chat as
new. Two things followed. A client that only sent turns never got a stored chat: no owner, no pin,
so a second account or a second agent could continue the same conversation. And a deleted chat
looked like a new one: a browser tab that still showed it ran another turn and saved the whole
conversation back, although the delete dialog promises that it is gone. When does a chat id get
its owner, and what is an id after its chat was deleted?

## Considered Options

- **A — the first turn stores the chat, and a delete leaves a marker:** a turn in a chat that is
  not stored creates it with owner and pin before the agent runs; the owner's delete leaves a
  marker under the id, and turns and saves for a marked id are refused.
- **B — refuse a turn in a chat that is not stored:** closes both gaps with one check, but breaks
  every client that starts a chat with a turn, and the web client when its first save is late.
- **C — keep the deleted chat as a hidden record:** also tells deleted from new, but the content
  the person deleted stays on disk, which the delete promises not to do.
- **D — a marker that expires:** bounds the storage, but a tab left open longer than the period
  brings the chat back, which is the fault this decision ends.

## Decision

Chosen option: **A**, because it gives every chat an owner and a pin from its first turn without
refusing clients that worked before, and keeps a delete final without keeping what was deleted.

The first turn that an agent answers in a chat that is not stored yet stores it for the signed-in
account, pinned to that agent, before the agent runs. From then on the chat behaves like one the
browser created. When its owner deletes a stored chat, the kernel keeps a small marker with the id,
the time and the owner, and no content. A turn, an upload or a save for that id is refused: the
owner is told that the chat was deleted, every other account gets the same answer as for a chat
that is not theirs. The browser does not bring the chat back.

## Consequences

- 🟢 **Good:** owner and agent pin no longer depend on which client started the chat; a chat
  started through the chat API is listed for its account like any other.
- 🟢 **Good:** a delete holds against every open tab and every later save.
- 🔴 **Bad (accepted residual):** markers are never removed, so one small file per deleted chat
  stays; a deleted id can never be used again, also not on purpose.
- 🔴 **Bad (accepted residual):** a turn without a signed-in account still stores nothing, so such
  a chat has neither owner nor pin; and a storage failure while storing the chat is logged and the
  turn runs, as a failed pin always did.
- 🔴 **Bad (accepted residual):** a chat the kernel removes for its own reasons (a forced
  invalidation of an agent's sessions) leaves no marker, and an open tab can save it again.

## Rules

The rules that implement this decision: [AUT-43](../areas/auth-ownership.md#aut-43), [AUT-116](../areas/auth-ownership.md#aut-116), [CHN-11](../areas/channels-turns.md#chn-11).

## Changes
