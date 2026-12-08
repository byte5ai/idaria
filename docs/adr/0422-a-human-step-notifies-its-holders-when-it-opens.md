# 0422 — A Conductor human step notifies its holders when it opens

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** idaria owner (decision of 2026-12-08: "notify immediately, not the existing
  ones"); issue #2569, drift finding #2563
- **Supersedes:** none (adds to [ADR-0130](0130-conductor-human-steps-awaits-roles-and-approval.md),
  which does not cover the first message)

## Context and Problem Statement

Spec 005 US5 (acceptance 1) says that when a run reaches a human step, the addressed
principal is notified on the configured channel. The kernel never did that.
`openHumanAwait` wrote the await row and parked the run. The first channel message was the
first reminder, one `reminderInterval` after the step opened, and a step without a reminder
interval reached its holders only through the operator inbox. A comment claimed otherwise
(#2563). When should the holders first hear about a pending decision, who sends it, and what
happens to awaits that are already open when this ships?

## Decision Drivers

- A person who has to decide learns about it when the decision is due, not an hour later.
- One delivery path: holders resolved live, de-duplicated, `quorum: 'all'` filtering, the
  approval card, the `unreachable` signal. These already exist for reminders and must not
  fork.
- Replica-safe and crash-safe like reminders: at most one open notice per await.
- Upgrading must not send a wave of messages for steps that have been waiting for days.
- A workflow author can keep a step quiet (inbox-only, or first contact by reminder).

## Considered Options

- **A — The await worker sends the open notice on its next tick, claimed through a new
  `notified_at` column; existing awaits are backfilled as notified; a per-step opt-out
  `human.notifyOnOpen` (default on)**
- **B — The executor sends synchronously inside `openHumanAwait`**
- **C — Reuse `last_reminder_at`: leave it NULL to mean "notice owed"**
- **D — Keep inbox-only as the documented behaviour (correct the spec instead)**

## Decision Outcome

Chosen option: **A**.

- **Who sends:** the await worker. Every tick (one minute), before reminders, it lists waiting
  human awaits with `notified_at IS NULL` whose deadline has not passed
  (`listOpenNoticesDue`). It claims each one with a conditional
  `UPDATE … SET notified_at = now WHERE notified_at IS NULL AND status = 'waiting'`
  (`claimOpenNotice`), and only the winner delivers. It uses the same delivery as a
  reminder: live holders, `quorum: 'all'` without those who already answered, the
  `ApprovalReminder` card payload and the `unreachable` flag. The text is the step message
  without the `Reminder:` prefix. As with reminders, the send is at most once (see
  "Accepted residual risk" below).
- **Boot grace:** while the step's channel has no proactive sender yet (channel plugins
  register after the worker's first tick), the notice is not claimed and stays owed, for at
  most `OPEN_NOTICE_SENDER_GRACE_MS` (15 minutes) after the await opened. After that a
  missing sender counts as a configuration fault: the notice is spent and the await is
  flagged `unreachable`.
- **No current holder:** a role with no holder when the notice is sent spends the notice,
  flags `unreachable` and logs it, so the operator sees the step instead of a silent drop.
- **Reminder cadence:** the first reminder is due one `reminderInterval` after the open
  notice (`COALESCE(last_reminder_at, notified_at, created_at)`), so a short interval or a
  late tick never sends the notice and `Reminder:` together. Backfilled rows
  (`notified_at = created_at`) and opted-out steps keep the old cadence. An await that
  already sent a reminder is never sent an open notice (a row written by an older image
  after a rollback past 0019 has `notified_at` NULL but was already reminded).
- **Opt-out per step:** `human.notifyOnOpen: false` writes the await with `notified_at`
  already set. That step is then quiet until its first reminder, or appears in the inbox
  only. Absent or `true` means notify. The field is part of the graph schema
  (`conductor-graph.schema.json`), so a template or the builder can set it.
- **Timer awaits** (`principal_kind = 'timer'`) are written as notified and are also
  excluded by the listing query: they have nobody to tell.
- **Existing awaits:** migration `0019_await_open_notice.sql` (Conductor series) adds the
  column and sets `notified_at = created_at` for every existing row, in the same statement
  block as the `ADD COLUMN`. Awaits that were open before the upgrade keep the old behaviour,
  and a re-run of the migration cannot mark a newer await as notified.
- **Preview** sends nothing, as before (no await rows).

### Consequences

- 🟢 **Good:** Holders hear about a decision within about a minute, on the channel and in the
  card they already know from reminders. Spec 005 US5 acceptance 1 holds.
- 🟢 **Good:** One delivery path for open notice and reminder, so holder resolution, quorum
  filtering and the `unreachable` signal cannot drift apart.
- 🔴 **Bad:** Visible behaviour change: every human step of an existing workflow now sends a
  message when it opens. Workflows that relied on inbox-only steps need
  `notifyOnOpen: false`.
- 🔴 **Bad:** Up to one worker tick of latency. A holder without a channel binding is now
  flagged `unreachable` right after the step opens, not only after the first reminder.
- 🔴 **Accepted residual risk:** the notice is at most once. A crash after the claim, a send
  that throws (for example a Teams 5xx) or a holder lookup that fails spends it without
  retry, because a send with an unknown outcome may have arrived and a duplicate approval
  request is worse than a missing one (the same rule as droppable reminders). A step with a
  `reminderInterval` is caught by its first reminder; a step without one reaches its holders
  only through the operator inbox, with `unreachable` set where nobody was reached.
- ⚪ **Neutral:** The operator UI's step editor in `byte5ai/idaria-admin` does not offer the
  toggle yet. The field round-trips through the graph JSON, and a UI control is a follow-up.

## Pros and Cons of the Options

### A — Worker tick, `notified_at`, backfill, opt-out

- 🟢 Reuses the replica-safe claim pattern and the whole reminder delivery path.
- 🟢 The executor stays free of channel delivery (ADR 0131: the engine decides, the kernel
  performs, and delivery stays in the worker).
- 🔴 A migration and a new column.

### B — Send inside `openHumanAwait`

- 🟢 No tick latency.
- 🔴 The executor would need the proactive sender, binding store and holder resolver. A slow
  or failing channel would sit inside the run's lease, and a crash-and-resume could send
  twice (the idempotent `create` does not tell whether the notice went out).

### C — Reuse `last_reminder_at`

- 🟢 No migration.
- 🔴 Overloads one column with two meanings. Claiming the notice would shift the reminder
  clock, and existing open awaits (all `last_reminder_at IS NULL` until their first
  reminder) would get a wave of notices on deploy.

### D — Inbox-only by design

- 🟢 Nothing to build.
- 🔴 Contradicts the spec and what workflow authors expect: an approval nobody hears about
  waits until its deadline.

## More Information

- Code: `middleware/src/conductor/{awaitStore,awaitWorker,runExecutor}.ts`,
  `middleware/packages/conductor-core/src/{types,schema}.ts`,
  `middleware/src/conductor/migrations/0019_await_open_notice.sql`.
- Tests: `middleware/test/conductorOpenNotice.test.ts`,
  `middleware/test/conductorOpenNotice.pg.test.ts`,
  `middleware/packages/conductor-core/test/fixtures.test.ts`.
- Related: [ADR-0130](0130-conductor-human-steps-awaits-roles-and-approval.md),
  [ADR-0131](0131-conductor-pure-engine-decides-the-kernel-performs.md),
  [ADR-0128](0128-conductor-durable-runs-lease-fencing-and-reconcile.md); Spec 005 US5.
