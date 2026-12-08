### Fixed — a failed Teams install no longer leaves a bot Teams never lists (#2599) (2026-12-08)

Seen on idaria-dev: the first `POST /teams/{id}/installedApps` of a new agent answered 400
("Failed to execute Skype backend S2S request BulkMembershipS2SRequest"). Graph had created the
app installation, but the bot never joined the team. The replication wait retried, Graph answered
409, the connector reported `already-existed`, and the identity became `installed`: Teams never
listed the bot until an operator removed the app from the team and installed it again. The
provisioning runner now distrusts `already-existed` after an install attempt of its own failed, in
the same run or in the failed run it resumes (state not `installed`, an error recorded, the app
published): it removes the app from the team or chat (`uninstallFromTeam` / `uninstallFromChat`)
and installs it once more. A clean `already-existed` stays idempotent. A connector without the
uninstall method keeps the old outcome and logs that the install may be incomplete. No migration,
no new environment variable.
