# 0190 — A person's memory decision stands: retired turns, one promotion path, jobs merge only near-exact machine copies

- **Date:** 2026-11-26
- **Deciders:** Owner (autonomous wave 5, recommendation of the 2026-11-26 recheck); issues #1819,
  #1835, #1861, #1862, #1864
- **Replaces:** auto-merge from cosine 0.90 keeping the older entry, and promotion that counted a
  turn as done only while its derived entry existed

## Context

Memorable knowledge in the graph ([ADR-0004](0004-knowledge-graph-as-memory-substrate.md)) comes
from three writers: a person saving it, live auto-promotion after a turn, and the administrator's bulk
promotion over stored turns. Two jobs curate it: a duplicate detector that also deletes duplicates
itself, and a contradiction detector. They disagreed: deleted or merged entries were minted again
by the next bulk run, bulk entries skipped the excerpt rule and per-agent isolation
([ADR-0019](0019-discretion-as-information-flow-control.md)), auto-merge deleted a hand-saved
correction that differed in one date, deleting an entry left its pairs open, and a cut-off
contradiction verdict was dropped for good.

What lifecycle do an entry and its source turns follow, and which decisions may a job take without
a person?

## Considered Options

- **A — Retirement mark on the turn; jobs act only on machine-made, near-exact copies:** one mark
  where promotion already looks; deleted content leaves the graph.
- **B — Tombstone nodes for deleted entries:** keeps the history of what was deleted; lost because
  every read (recall, lists, topics, purge counts) must filter tombstones, one missed filter
  resurrects deleted knowledge, and it keeps deleted content stored against what the delete dialog
  promises.
- **C — Turn off auto-merge and bulk promotion:** no job ever deletes or creates on its own; lost
  because re-learned duplicates pile up again and promotion of historical turns disappears.

Within A, mapping a Public API key to its owning user was rejected, because it would put what a
key's caller said into a person's memory; marking every hand-saved entry as manually authored was
rejected, because that also moves it into the durable recall tier and, in member-scoped rooms,
shows it as an administrator-authored row.

## Decision

Chosen option: **A**, because it fixes every reported path with one mark on the turn, keeps
deleted content out of the graph, and keeps automatic dedup for its actual purpose: re-learned
copies of the same fact.

What someone deleted or discarded does not come back by itself: every deletion of an entry marks
its source turns retired, and promotion skips them, while a manual save stays possible. Only
people own memorable knowledge, so a turn without a person owner (a Public API key's turn) is not
promoted. Bulk promotion produces the same entry as live promotion. Auto-merge flags similar
pairs, but resolves one itself only when both sides are textually the same once case, whitespace
and punctuation are dropped, and it only ever retires a machine-made entry no person corrected; a
date, an amount or "approved" versus "rejected" may be a correction and stays an open pair for an
administrator. A job's change is audited as the job's. Deleting an entry closes its open pairs, and no
resolution may keep a side that no longer exists. A contradiction check whose verdict was lost is
retried, a bounded number of times.

## Consequences

- 🟢 **Good:** Deleted, discarded and merged-away knowledge stays gone; bulk entries look like live
  ones and keep per-agent isolation.
- 🟢 **Good:** A correction ("November 13" after "November 10") is never deleted by a job; it
  surfaces as an open pair and to the contradiction check.
- 🟢 **Good:** The audit trail tells a job's delete from a person's.
- 🔴 **Bad (accepted residual):** Fewer pairs resolve by themselves; paraphrased auto-saved
  duplicates below the near-exact threshold wait for an administrator.
- 🔴 **Bad (accepted residual):** A turn retired by mistake is promoted again only by a manual save
  or by an administrator lifting the retirement; no job brings it back.
- ⚪ **Neutral:** "Hand-saved" is derived from who created the entry, not from the
  manually-authored flag. Purge is a separate path and does not retire turns (ADR 0120).

## Rules

The rules that implement this decision: [AUT-54](../areas/auth-access.md#aut-54),
[MEM-27](../areas/memory-purge.md#mem-27), [MEM-37](../areas/memory-recall.md#mem-37),
[WUI-35](../areas/web-ui-admin.md#wui-35).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
