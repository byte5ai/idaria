# 0131 — Conductor: a pure engine decides the path, the kernel performs the steps

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers; from the Conductor spec (clarification session 2026-06-16),
  implemented in #388; later rules from #330, #1698, #1703, #1699 (recorded retroactively from the
  code on main)
- **Replaces:** model-driven coordination, where an agent called a helper as a tool or forgot to

## Context

Before the Conductor, a model decided multi-agent coordination: an agent might call a helper as
a tool, or forget to. Nothing in the runtime owned the order of steps or enforced a hand-off, so a
process could stall silently. Administrators need auditable processes that mix agent steps,
deterministic actions and human decisions; a workflow must be data that an administrator, the chat
builder and a template can all author, store, diff and check before it runs, and the same workflow
with the same step results must always take the same path.

Who decides which step comes next, and in what language is that decision written?

## Considered Options

- **A — A declarative graph, decided by a pure engine; the kernel performs the I/O:**
  deterministic, testable, serializable; less expressive than code.
- **B — Model-driven progression with guards** (prompt-level hand-offs plus checks): no new engine,
  but lost because the stall the feature exists to remove stays possible.
- **C — Workflows as code** (scripts or expressions evaluated at run time): fully expressive, but
  lost because it puts administrator-authored code in the kernel process and cannot be validated before
  it runs.
- **D — An external workflow engine or a separate repository:** mature durability features, but
  lost because internal packages would have to be published and versioned across repositories for
  something that ships as one image with the kernel.

## Decision

Chosen option: **A**, because step progression must never depend on a model remembering to hand
off, and a run that cannot continue must say why instead of guessing or hanging.

A workflow is a graph of data: agent, action, human and timer steps, transitions with optional
guards, an entry step and triggers. A small engine package with no I/O decides the next step; the
kernel stores runs and performs the steps. Guards and exit conditions are a small predicate
language, never code, and a missing value makes a predicate false instead of failing. The engine
never picks among candidates: exactly one matching transition advances, several or none with no
fallback leave the run stuck, and a stuck run ends failed with a stated cause, as does a run that
exceeds its step budget. Validation refuses a graph that cannot run; loops are bounded by attempt
counters the executor keeps, not by the model. Everything lives in this repository and ships in the
kernel image.

## Consequences

- 🟢 **Good:** Progression is reproducible and unit-testable without a database or a model.
- 🟢 **Good:** The designer, the chat builder, templates and `POST /conductors` all produce the same
  graph and get the same verdict from one validation.
- 🔴 **Bad (accepted residual):** The predicate language is deliberately small. A condition it
  cannot express needs an agent step that emits a structured verdict, or an action.
- 🔴 **Bad (accepted residual):** `matches` compiles an administrator-authored regular expression per
  evaluation; an invalid pattern is false, a slow one is not bounded.
- 🔴 **Bad (accepted residual):** A graph with overlapping guards publishes and only fails at run
  time, as ambiguous guards.
- ⚪ **Neutral:** No parallel branches, no sub-workflow call and no N-of-M quorum; the deadline
  fallback is an in-graph transition only.

## Rules

The rules that implement this decision: [CON-14](../areas/conductor-runs.md#con-14).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
