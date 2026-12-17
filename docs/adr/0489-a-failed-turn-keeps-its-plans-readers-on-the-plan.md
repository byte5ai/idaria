# 0489 — A failed turn keeps its plan's readers on the plan

- **Date:** 2026-12-17
- **Deciders:** idaria maintainers (issue #3195)
- **Replaces:** plans of failed turns that recall never offered under discretion or a Privacy Shield

## Context

A planned turn stores its plan before the model runs. Only a turn that completes and writes its
Turn record links the plan to it, and the Turn carries what recall checks: the discretion labels of
what the turn read, and whether it ran without a shield. A turn that fails (a model error, a blocked
mask, a client that leaves), or whose Turn write fails, leaves a plan with unfinished work and no
known writing turn. Discretion
and the shield therefore never offered such a plan under "Open plans", which is exactly the work a
later conversation should resume. Which facts may make that plan readable, and who writes them?

## Considered Options

- **A — The failing turn stamps the plan:** before its context ends, the turn keeps its label set
  under its own run id, then writes that id, the owner and whether it ran unshielded onto the plan.
- **B — Leave such plans out (the previous approach):** safe, but the plans that most need resuming
  never come back where readers must be known; it lost on the issue.
- **C — A label subject of its own for plans:** the same facts, but a schema change for every
  operator and a second lookup path, with nothing gained over a run id the labels can already be
  kept under.
- **D — The plan runner snapshots the labels after every step:** a plugin would write what decides
  who may read, and labels read after the last step would be missing; it fails open.

## Decision

Chosen option: **A**, because the turn that knows the readers writes them, the recall checks stay
as they are, and a plan with no known writing turn is still not recalled where readers must be known.

A turn that ends without reaching its end-of-turn step, or reaches it without a written Turn,
keeps its label set first, then stamps its plan. Discretion treats the stamped run id as the plan's writing turn and brings its labels into the
recalling turn, as for any recalled plan. Under a Privacy Shield a plan linked to a Turn is judged by
that Turn; a plan with no Turn is shown only when its failed turn stamped it as shielded. A plan stamped
unshielded stays out under a shield even once linked to a Turn. Only the kernel writes the stamp: a
plugin that tries is refused, since a stamp could unlock a plan. A plan
whose stamp could not be written, or whose process died mid-turn, keeps unknown readers and stays out.

## Consequences

- 🟢 **Good:** the open plans of failed turns come back under "Open plans", checked like any other.
- 🟢 **Good:** no schema change; the stamp rides on the plan and the label store as it is.
- 🔴 **Bad (accepted residual):** the stamp holds what the turn knew when it failed; a label the turn
  would have read after that point never existed, so nothing is lost, but a plan that crashed with
  its process stays unrecalled under discretion and the shield.
- 🔴 **Bad (accepted residual):** the stamp reads the plan once; a plan the plan runner had not yet
  stored when the turn failed (its time-bounded hook still running) stays unstamped and out. This
  fails closed.

## Rules

The rules that implement this decision: [TRN-15](../areas/turn-pipeline-loop.md#trn-15),
[PRV-13](../areas/privacy-provenance.md#prv-13), [PRV-24](../areas/privacy-attachments.md#prv-24).

## Changes
