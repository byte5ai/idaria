# 0083 — One neutral model contract; vendor SDKs live only in wire-format adapters

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main; adapter registry
  from #298, model call gate from #2090)
- **Replaces:** the Anthropic SDK as the kernel's de facto model interface

## Context

[ADR-0003](0003-capability-based-multi-provider-middleware.md) decided that the kernel depends on
capability interfaces, not on vendors, but not what the model interface looks like, where vendor SDK
code may live, or how a provider is added. The kernel began on the Anthropic SDK, and the
agent runtime's large, loosely typed tool loop still builds and reads Anthropic-shaped messages; a
rewrite to new types is where a refactor without behaviour change goes wrong. Adding a provider
that speaks a known protocol should need data, not code, and no provider may forget the kernel's
model call gate ([ADR-0017](0017-model-gateway-and-execution-contexts.md)).

How does text generation become provider-neutral without rewriting that loop, and what must every
provider implementation do?

## Considered Options

- **A — Neutral contract package, adapters keyed by wire format, declarative provider
  descriptors:** new providers without code, SDKs confined by lint, one gate; quirk flags grow
  with every vendor deviation.
- **B — Adapters keyed by provider id** (one adapter package per vendor): keeps each vendor's
  oddities in its own package; lost because every OpenAI-compatible vendor repeats the same
  mapping and a plugin must ship code to add a provider.
- **C — Keep the Anthropic SDK shape as the internal interface and convert other vendors to it:**
  no change to the loop and no seam; lost because every other vendor is expressed in one vendor's
  terms and the SDK types spread through all packages.

## Decision

Chosen option: **A**, because it confines vendor code to a few packages, turns a compatible
provider into data, and leaves the agent runtime loop untouched.

There are three layers: a neutral contract package, a runtime that imports no vendor SDK, and
adapter packages that hold the SDKs and the wire mapping. Importing a vendor SDK anywhere else is a lint error
wherever the linter runs; the repository's lint run covers production sources, not tests. Adapters are keyed by wire format (OpenAI-compatible, Anthropic, Claude CLI, OpenAI
Responses); a provider that speaks an existing format is only a descriptor, from a plugin
manifest's `llm_provider` block or the built-ins, and its deviations from plain OpenAI are quirk
flags. Only a new protocol needs a new adapter. The agent runtime keeps its Anthropic-shaped
internal format and translates only at the provider boundary. Every provider passes the model
call gate before it reaches its backend; the gate lives in the contract package so a provider
cannot be written without seeing it, and the host installs what it does. The contract is
versioned, and the narrow `ctx.llm` surface of the plugin API is a consumer of it, not a second
contract.

## Consequences

- 🟢 **Good:** OpenAI, Mistral and MiniMax run on one adapter; a new compatible provider is a
  manifest block.
- 🟢 **Good:** The gate, error classification and usage shape are the same for every provider, so
  fallback and metering need no vendor branch.
- 🔴 **Bad (accepted residual):** The agent runtime still thinks in Anthropic blocks; every request
  crosses two mappings (loop → neutral → vendor), and a neutral feature the loop cannot express has
  to be added in the seam as well.
- 🔴 **Bad (accepted residual):** Vendor preview features need an escape hatch in the request,
  which is provider-specific data in a neutral type.
- 🔴 **Bad (accepted residual):** The gate depends on each adapter calling it. A third-party
  adapter that does not call it runs past the gateway, and nothing detects that.
- ⚪ **Neutral:** The Claude CLI is a wire format although it is not HTTP (ADR 0086).

## Rules

The rules that implement this decision: [MOD-1](../areas/models.md#mod-1),
[MOD-2](../areas/models.md#mod-2).

## Changes

- 2026-12-14, #2828, #3022: the lint run covers production sources only, so tests may import vendor SDKs.
