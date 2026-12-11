# 0013 — Speaker stamping, one typed emitter and a fail-closed identity guard

- **Date:** 2026-11-19
- **Deciders:** Owner (byte5); spec author iret77
- **Replaces:** —

## Context

Nothing prevented an agent from answering "as" another agent: no harness guard, no prompt rule.
The fact check tests claims against tool traces, not speakers, and is off by default.
User-visible output leaves the kernel on many paths (model loop, fast lane, deterministic actions,
Conductor `say`, notices, errors), not all of which knew who was speaking, and the web chat showed
no speaker per message. AI disclosure must stay: agents are humanised transparently, never
deceptively.

How do we guarantee that every message names its real speaker and that no agent text claims to be
someone else, or to be human?

## Considered Options

- **A — Harness-stamped speaker, one typed emitter, mandatory identity guard:** a structural
  guarantee plus a textual guard with defined coverage; every output path must move onto the
  emitter.
- **B — Prompt rules plus the existing fact check:** cheap; lost because prompts are not
  enforcement, and the fact check is optional and covers facts, not speakers.
- **C — Speaker stamping only, no textual guard:** simple and deterministic; lost because an agent
  can still write "Mira says …" or "I am Anna from sales" in its own text.

## Decision

Chosen option: **A**, because no model output may change who a message is from, every output path
(streaming and deterministic ones included) must be covered, and the guard must not depend on
optional components or configuration.

Every answer carries a speaker, an agent or `system`, taken from the routing decision and never
from model output; channels render it natively (own bot, name and avatar) and add a plain name
line only where the speaker would otherwise be unclear. Every user-visible output goes through one
emitter that stamps the speaker; a path that cannot name its speaker cannot emit. Each emission
has a type that decides its checks: model prose passes the identity guard, templates and
management-layer notices pass template rules without a model, and side-channel data
([ADR 0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md)) passes discretion
and audience checks and is never seen by a model. The identity guard is mandatory, fails closed
and is independent of the fact check: it blocks claims to be human and claims to be, or quote,
another agent outside a harness consultation reference, with a deterministic check against the
directory of names first and a model judge second. A streamed sentence is released only after it
passes together with all text so far; a failure or timeout blocks the rest and appends an honest
`system` notice. Since then the guard has been refined without changing this decision: after a
consultation an agent may state the bare fact that a colleague answered, and the whole answer is
judged (ADR 0379, [ADR 0018](0018-consultation-instead-of-delegation.md)); the judge reads long
answers in overlapping windows (ADR 0383); and a blocked draft gets one rewrite before the notice
goes out (ADR 0391). Structural attribution is guaranteed; textual claims are guarded with coverage
defined by tests, and the guard is never called a proof.

## Consequences

- 🟢 **Good:** The speaker is a structural fact available to every channel, audit and receipt.
- 🟢 **Good:** One emitter is the single place to enforce disclosure, discretion and decoration
  rules.
- 🔴 **Bad (accepted residual):** Sentence-wise release adds latency to streamed answers.
- 🔴 **Bad (accepted residual):** The model layer of the guard costs a model call where it runs,
  and a blocked draft's rewrite costs one more model round and guard check.

## Rules

The rules that implement this decision: [AGT-7](../areas/agent-model.md#agt-7), [AGT-8](../areas/agent-model.md#agt-8), [AGT-9](../areas/agent-model.md#agt-9), [AGT-10](../areas/agent-model.md#agt-10), [AGT-11](../areas/agent-model.md#agt-11), [AGT-69](../areas/agent-model-consultation.md#agt-69), [AGT-71](../areas/agent-model-consultation.md#agt-71), [PRV-34](../areas/privacy-runtime.md#prv-34), [CHN-20](../areas/channels-adapters.md#chn-20).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
