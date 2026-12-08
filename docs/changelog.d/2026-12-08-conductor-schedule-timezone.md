### Conductor: a cron trigger can name its time zone

A cron trigger in a workflow graph takes an optional `timezone` (IANA name). Publishing stores it with the schedule, so "weekdays 9:30 Europe/Berlin" no longer shifts with daylight saving time. Without the field the stored zone is kept and a new expression starts in UTC, as before (ADR 0250). Unknown zones and one expression with two zones are refused at publish (`invalid_cron_timezone`, `conflicting_cron_timezone`). The builder agent is told about the field.
