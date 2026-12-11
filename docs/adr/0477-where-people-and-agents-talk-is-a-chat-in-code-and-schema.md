# 0477 — Where people and agents talk is a chat in code, schema and API; the memory key keeps its literal

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code name `conversation` for a 1:1 chat, a group chat, a thread or a meeting
  chat, in all four migration series, the plugin API and the channel SDK

## Context

The glossary says chat; the code said `conversation` in identifiers, HTTP fields, tables and
columns of four migration series, kernel service names, event ids, environment variables and the
texts a model reads. `chat` already named other things in code (the web chat, chat sessions, a
chat completion, the debug chat). Channel platforms use the word in their own formats: the Bot
Framework's activity and reference, Slack's API, a realtime transcription API. One literal enters
the hash from which the memory key of a chat is derived. The owner decided on 2026-12-11 that the
code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
How far does the rename go, and what happens where the new name is taken?

## Considered Options

- **A — `chat` everywhere the kernel owns the name; third-party formats and the hashed literal
  stay; a taken name gets a more specific one.**
- **B — Aliases for the old service names, fields and environment variables:** lost; every alias
  is a second spelling in storage and comparisons.
- **C — Rename the hashed literal and re-key every memory tree:** lost because a miss orphans a
  chat's memory, and nothing a person sees improves.
- **D — Refuse the stored value `per_conversation` of the AI disclosure frequency:** lost because
  refusing it would fall back to the channel default and silently change how answers are marked.

## Decision

Chosen option: **A**.

`chatId` replaces `conversationId` in every identifier, field and stored reference; tables,
columns, the notify channel, the kernel services (`chatMessages`, `chatSend`, `chatContext`), the
event ids (`chat.message.created`, `chat.members.*`), the trigger context and target kind and the
environment variables follow. The public API's `POST …/chat` takes `chatId`; its strict body
refuses the old field. The one-line rule for existing names: what already said `chat` for another
thing keeps its name, and a new name that would collide is made specific (a turn of the history,
a member of the roster, a linked chat).

Migrations in all four series (core, knowledge graph, Conductor, routines) rename tables, columns
and constraints and rewrite stored values, references in the kernel's own shape, workflow graphs
and drafts. They run twice without change. The stored disclosure frequency is moved at start and
by the migration. Old environment variables stop the kernel at start; a manifest that names an
old service or blueprint addition is refused by name.

Frozen, each pinned by a test:

- **The literal `conversation` in the memory key of a chat.** It is the first part of the hashed
  tuple; changing it orphans every existing memory tree. Two digests computed before the rename
  are pinned.
- **Third-party wire names**, only where that format is read or written: the Bot Framework's
  `conversation` object, reference and endpoints, Slack's API methods, Microsoft Graph's chat
  resources, the realtime transcription events, a CLI tool's name.
- **Old table names** stay reserved from plugin SQL next to the new ones.

Not migrated: audit rows, references a plugin stores in its own shape, event ids a plugin chose.

## Consequences

- 🟢 **Good:** One word from the UI to the column; the foreign word appears only where a foreign
  format is handled, each place listed with its reason.
- 🔴 **Bad:** Breaking for idaria Admin, every channel plugin, the moderator plugin and every
  client of the public API. An older Teams plugin does not start against the renamed table.
- 🔴 **Bad (accepted residual):** No rollback across the migrations; the way back is the
  database backup.
- 🔴 **Bad (accepted residual):** A reference a plugin stored in its own shape keeps the old
  field; the plugin migrates it.

## Rules

The rules that implement this decision: [CHN-28](../areas/channels-turns.md#chn-28),
[CHN-29](../areas/channels-turns.md#chn-29), [PLG-135](../areas/plugin-platform-data.md#plg-135),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
