# 0471 — An agent's question to a person is a clarifying question in code; the tool keeps its name

- **Date:** 2026-12-11
- **Deciders:** Owner (byte5), kernel maintainers
- **Replaces:** the code names of the "user choice" family for the question an agent puts to a
  person before it goes on

## Context

[ADR-0455](0455-konsultation-is-agent-to-agent-rueckfrage-is-agent-to-person.md) named the
question an agent asks a person the clarifying question ("Rückfrage"). The code called the open
question a "pending user choice": on the turn result, in the final event of the chat stream, in
the key a tool result carries, and in the Agent Builder's coordinator and route. The model raises
it through a tool named `ask_user_choice`, which offers two to four buttons. The owner decided on
2026-12-11 that the code follows the glossary
([ADR-0464](0464-the-glossary-keeps-industry-english-and-one-word-per-thing.md)) as a hard cut.
Does the name a model reads follow too?

## Considered Options

- **A — Rename the identifiers, fields, routes and codes; keep the tool name.**
- **B — Rename the tool to `clarifying_question` as well:** lost because the tool name is what
  the model reads. A tool of that name invites open questions, and the tool can only offer two to
  four fixed answers; prompts and stored tool calls name it too.
- **C — Keep "user choice" everywhere:** lost because the stream and the SDK keep a word the
  product does not use.

## Decision

Chosen option: **A**.

The open question is a pending clarifying question: in the channel SDK's turn result and the
final stream event (`pendingClarifyingQuestion`), in the key a tool result carries to raise one
(`_pendingClarifyingQuestion`), in the Agent Builder (the route
`…/drafts/:id/clarifying-question/:choiceId`, events and codes `clarifying_question_*`).

A tool result that still carries the old key raises no question; the kernel logs it by name. No
stored data changes.

Frozen, pinned by a test:

- **The tool name `ask_user_choice`**, also as `mcp__idaria__ask_user_choice` towards a
  subscription CLI and as the Agent Builder's tool id. It is model-facing and describes what the
  tool can do.
- **The choice card** keeps its name: it is the shape a channel renders, also used by other
  questions.

Not renamed because they are other things: the credential ask of the credential keychain, and
the way a helper asks its caller.

## Consequences

- 🟢 **Good:** SDK, stream and routes use the glossary's word; the model keeps a tool name that
  says what the tool does.
- 🔴 **Bad:** Breaking for idaria Admin, every channel plugin (the stream field and the SDK
  type) and every plugin whose tool raises a question through the old key.
- 🔴 **Bad (accepted residual):** A plugin that still returns the old key no longer gets its
  question shown; the turn goes on without it and only the kernel log says why.
- 🔴 **Bad (accepted residual):** Code and model name the same thing differently
  (`clarifyingQuestion`, `ask_user_choice`); the area spec states it.

## Rules

The rules that implement this decision: [TRN-42](../areas/turn-pipeline-loop.md#trn-42),
[DOC-31](../areas/product-docs.md#doc-31).

## Changes
