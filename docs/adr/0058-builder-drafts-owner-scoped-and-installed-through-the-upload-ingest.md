# 0058 — Builder drafts belong to one administrator; a draft is installed through the same ingest as an uploaded ZIP

- **Date:** 2026-11-25 (recorded retroactively from the code; restored as a current record on 2026-12-14)
- **Deciders:** idaria maintainers
- **Replaces:** —

## Context

A Plugin Builder draft is work in progress: a spec, slots, transcripts and test settings of one person, saved on
nearly every keystroke. At some point it becomes an installed plugin, and later its administrator wants to change
that plugin again. A draft is also mirrored into profile storage, so the profile routes can snapshot, diff and roll
it back. Who may see a draft, how does it become a plugin, and how long does its ownership reach?

## Considered Options

- **A — Owner-scoped local store, install through the upload ingest, edit by cloning;** profile routes re-check
  the owner while the draft row exists (soft-deleted included).
- **B — Drafts in the shared database, visible to every administrator:** lost; a draft holds half-finished code and
  notes of one person.
- **C — A dedicated, trusted install path for generated plugins:** lost; a generated plugin must not be easier to
  install than an uploaded one.
- **D — Edit in place with a lock on the installed plugin:** lost; an edit in progress would block the running
  plugin.
- **E — A durable owner on every profile snapshot, so ownership outlives the draft:** not chosen for now; it needs a
  schema change and a backfill for existing snapshots, for a gap that opens only after a purge.

## Decision

Chosen option: **A**, because it keeps drafts private, gives generated and uploaded plugins one install pipeline and
one error contract, and never takes a running plugin away.

Every draft read and write is scoped to the signed-in administrator; another administrator is answered as if the
draft did not exist. Deletion is soft. Install builds the draft and hands the package to the same ingest as an
upload. Editing an installed plugin clones its source draft. Every profile route whose profile id is a draft checks
that draft's owner first, soft-deleted drafts included, because their snapshots outlive the deletion; a failed owner
lookup refuses.

## Consequences

- 🟢 **Good:** One install pipeline for upload, Hub and Builder; a running plugin is never blocked by an edit.
- 🟢 **Good:** A deleted draft's snapshots, agent.md and knowledge stay its owner's.
- 🔴 **Bad (accepted residual):** Once a draft is removed from the draft store, nothing records whose its snapshots,
  agent.md and knowledge were. They then read like a bootstrap profile's: any administrator can list, read, download,
  mark deploy-ready and roll back to the snapshots, and read and change the agent.md and knowledge. Accepted because a
  draft leaves the store only when its owner deletes it permanently, a deleted, published draft passes its grace
  period, or a failed self-extension install removes its temporary draft, every administrator already holds the instance's highest role,
  and option E costs a migration; revisit when administrators get separate rights.
- 🔴 **Bad (accepted residual):** Drafts are single-owner; a colleague cannot continue them, and the owner key is
  the session e-mail, so a changed e-mail orphans drafts.
- 🔴 **Bad (accepted residual):** A local store binds the Builder to one instance per volume; two clones of a
  plugin publish independently, the later version wins.

## Rules

The rules that implement this decision: [BLD-25](../areas/builder-plugin-builder.md#bld-25),
[BLD-28](../areas/builder-plugin-builder.md#bld-28).

## Changes

- 2026-12-14, #3042: restored as a current record; profile routes re-check the owner of a draft, soft-deleted
  included (#2819), and the post-purge gap is recorded as an accepted residual instead of a tracked deviation.
