# 0004 — Agent memory is a knowledge graph on Postgres with vector search

- **Date:** 2026-06-03
- **Deciders:** Core maintainers
- **Replaces:** —

## Context

idaria agents need durable memory that survives across turns, sessions and channels: facts
learned, plans made, processes followed, team insights. At answer time they must retrieve the
relevant slice of it. That knowledge is graph-shaped (people, plans, processes and documents joined
by typed edges), so retrieval often walks connections rather than only matching text, and it also
needs similarity search over embeddings. The store should run and back up with ordinary Postgres
tooling and slot in as a capability provider
([ADR-0003](0003-capability-based-multi-provider-middleware.md)), not as a hard-coded dependency.

What should back agent memory and retrieval?

## Considered Options

- **A — Knowledge graph over Postgres with a vector extension:** a typed graph of entities and
  relationships in Postgres, with embeddings for semantic search.
- **B — Vector store only:** embed everything and retrieve by similarity; lost because it has no
  first-class relationships and cannot answer "what depends on, belongs to or follows from"
  without bolting structure back on.
- **C — Dedicated graph database:** a Cypher-native engine as a separate datastore; lost because
  it is a second datastore to run, secure and back up, with a weaker or extra path for vector
  search, against the standard-infrastructure driver.

## Decision

Chosen option: **A**, because it captures both the relationships and the semantics of agent
memory in one store on standard, administrator-friendly Postgres, plugs in as a capability provider,
and offers several retrieval paths (similarity, direct query, relationship walk) over one source
of truth.

Agent memory is a typed knowledge graph in Postgres with vector embeddings. It is published as the
`knowledgeGraph@1` capability, exactly one provider active at a time, and its connection secret
lives in the vault rather than in plain configuration. Without a database an in-memory provider
(no vectors) stands in.

## Consequences

- 🟢 **Good:** Memory keeps its structure: retrieval can follow typed edges, not just match strings.
- 🟢 **Good:** Semantic recall and graph queries live in one store with one backup and one
  operational story; no separate graph engine; the store is swappable as a capability.
- 🔴 **Bad (accepted residual):** Graph traversal over a relational schema is more work to model
  and tune than in a native graph engine; deep walks need care to stay performant.
- 🔴 **Bad (accepted residual):** Several read paths (a retrieval helper, a query tool, a
  query-building helper) mean the system must guide which path fits a question, or recall
  becomes inconsistent.

## Rules

The rules that implement this decision: [MEM-1](../areas/memory.md#mem-1).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
