### Fixed — an agent's wake_every cron uses the shared cron check (2026-12-14)

An agent's `wake_every` trigger checked its cron with the older `isValidCron`, whose `parseInt` reading let `?`, `5L`,
`1#2` and nicknames such as `@daily` through, so a trigger could store a pattern that runs differently from what it
says (#2775, AGT-37). The trigger policy now uses `checkCronSchedule` like routines and Conductor schedules, in the
trigger's zone (UTC without one): `too_frequent` answers `interval_too_short`, every other refusal `invalid` with the
check's message. Triggers already stored are not re-checked.
