# 0486 — Native OpenAI speaks the Responses API; OpenAI-compatible providers stay on Chat Completions

- **Date:** 2026-12-17
- **Deciders:** idaria maintainers
- **Replaces:** Chat Completions as the only endpoint of the OpenAI adapter

## Context

The OpenAI adapter spoke only Chat Completions, the endpoint every OpenAI-compatible server
implements. Newer OpenAI reasoning models refuse their own default reasoning effort together
with function tools on that endpoint and answer every such request with a 400. An agent turn
always carries tools, so an agent on such a model failed every turn, and the fallback model does
not take over on a 400. OpenAI names two ways out: send no reasoning at all when tools are
present, or use the Responses API. Which endpoint does native OpenAI use, and what happens to the
compatible providers that only offer Chat Completions?

## Considered Options

- **A — Native OpenAI on the Responses API, the endpoint chosen per provider:** reasoning and
  tools work together; the compatible family keeps Chat Completions; two request mappings live in
  one adapter.
- **B — Switch reasoning off whenever tools are sent:** a small change; lost because it turns
  reasoning off for every agent turn on these models, the turns that need it most.
- **C — A new wire format for native OpenAI:** a clean split per protocol; lost because the
  provider would leave the adapter that also lists its models, and a plugin that shadows the
  built-in OpenAI provider would have to change its wire format to keep working.

## Decision

Chosen option: **A**, because it keeps reasoning on for agent turns without touching the
providers that only speak Chat Completions.

The OpenAI adapter calls one of two endpoints. A provider descriptor may name it as a quirk; the
built-in OpenAI provider names the Responses API, and a provider with the id `openai` that names
none gets it as well, so a plugin that shadows the built-in keeps working. Every other provider
keeps Chat Completions unless its descriptor opts in. On the Responses API idaria asks OpenAI not
to store the conversation, on every request and without a way for a descriptor to switch it on,
so the data posture stays that of Chat Completions. A reasoning effort is sent only to models
known to take one, which now includes every GPT generation from 5 on.

## Consequences

- 🟢 **Good:** Agents on reasoning models such as `gpt-6.1-sol` work with tools and keep their
  model's default reasoning.
- 🟢 **Good:** Streaming, tool calls, usage, error classification and the fallback rules are the
  same on both endpoints; nothing changes for Mistral, Ollama, vLLM, Azure or MiniMax.
- 🔴 **Bad (accepted residual):** Reasoning items are not sent back between the calls of a turn,
  because the neutral contract has no place for them and nothing is stored on OpenAI's side. A
  reasoning model starts its reasoning anew after each tool call.
- 🔴 **Bad (accepted residual):** An OpenAI key restricted to Chat Completions stops working for
  agent turns until the Responses permission is granted; key verification lists models and does
  not notice.
- ⚪ **Neutral:** The ChatGPT subscription provider keeps its own Responses adapter. It shares only
  the reasoning-model list, so its gpt-6+ models now get an effort and lose a non-default temperature too.
- ⚪ **Neutral:** The Responses API takes no output cap below 16 tokens; smaller budgets are raised.

## Rules

The rules that implement this decision: [MOD-62](../areas/models.md#mod-62).

## Changes
