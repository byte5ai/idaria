### Fixed — human-step reminder comment matches the code (#2563) (2026-12-08)

The comment on `ConductorAwaitStore.listRemindersDue` said the holder of a human step is
notified when the await opens. Nothing sends that message: the first channel message is the
first reminder, one `reminderInterval` after the step opened, and a step without a reminder
interval appears only in the operator inbox. The comment now says so. Notifying on open, as
Spec 005 US5 describes it, is tracked in #2569. Comment only, no behaviour change.
