### Added — a Conductor human step notifies its holders when it opens (#2569, ADR 0422) (2026-12-08)

When a run reaches a human step, its holders now get the step's message on its channel
right away (within one await-worker tick), with the same approval card as a reminder and
without the `Reminder:` prefix. Before, the first message was the first reminder, one
`reminderInterval` later, and a step without a reminder interval reached nobody outside the
operator inbox (Spec 005 US5; drift found in #2563). The worker claims each notice once
(`notified_at`, claim-then-send, replica-safe) and delivers it through the reminder path.
The first reminder is due one interval after the notice, never in the same tick; the notice is at most once and stays owed for up to 15 minutes while the channel's sender is not registered yet (boot). A step can opt out with `human.notifyOnOpen: false`; timer
awaits are never notified. Migration `0019_await_open_notice` (Conductor series) adds
`conductor_awaits.notified_at` and marks every await that already exists as notified, so an
update sends no wave of messages for steps that were already waiting. Visible change:
existing workflows now message their holders whenever a human step opens. No new
environment variable.
