### Fixed — an empty numeric config variable means the default, not 0 (2026-12-14)

A line such as `AUTH_SESSION_MAX_LIFETIME_HOURS=` in `kernel/.env` was read as 0, because the
config schema coerces numbers and an empty string coerces to 0. For a setting with a lower
bound the kernel then stopped at boot with `Too small: expected number to be >=4`, a message
about a value nobody had set. For a setting where 0 is allowed it took 0 without a word:
`AGENT_TURN_MAX_PER_MINUTE=` removed the per-agent turn ceiling instead of keeping 60. Empty
optional string settings already counted as unset, and one numeric setting
(`WS_SESSION_FRAME_RECHECK_MS`) did too.

Every numeric field of the config schema (77) now treats an empty or blank value as unset and
uses its default. One helper wraps the whole schema, so a field added later is covered as
well. An explicit `0` still means 0 where the field allows it, and a non-numeric or
out-of-range value still stops the boot. Rule DEP-18 in `docs/areas/deployment.md`, test
`test/configEmptyNumericEnv.test.ts` (#2970). No migration, no new setting.

#### Behaviour change: where a blank silently meant 0, write `=0` now

For twelve settings 0 is allowed and has a meaning of its own. An instance that left one of
them blank ran with that meaning and gets the default after the update. Ten of them loosen
something the blank had closed, with an effect on security, retention or cost; the last two
tighten. `docs/upgrading.md` has the same table and the three effects that a later correction
does not undo (a rotated webhook secret's grace deadline, spend already caused, fact-check
values stored at first install). Settings read outside the config schema, such as
`MCP_RESCAN_INTERVAL_MS`, are unchanged.

| Setting | A blank used to mean | A blank now means | Keep the old behaviour with |
|---|---|---|---|
| `CONDUCTOR_WEBHOOK_SECRET_GRACE_SECONDS` | rotating a webhook secret cut over at once | the superseded secret stays valid for 3,600 s | `=0`, or `?immediate=true` on the rotation |
| `CHAT_MESSAGES_GRACE_MS` | events of an ended subscription went at the next cleanup run | they are kept up to six more hours (21,600,000 ms); an event older than `CHAT_MESSAGES_MAX_AGE_DAYS` still goes at the next run | `=0` |
| `TRIGGER_MONTHLY_USD_PER_AGENT` | no firing with a budget above 0 could reserve spend | up to 25 USD per agent and month | `=0` |
| `TRIGGER_MONTHLY_USD_PER_INSTANCE` | no firing with a budget above 0 could reserve spend | up to 200 USD per instance and month | `=0` |
| `TRIGGER_MAX_USD_PER_FIRING` | a trigger asking for a budget above 0 per firing was refused (`budget_too_high`) | up to 1 USD per firing | `=0` |
| `TRIGGER_MAX_USD_PER_TRIGGER` | a trigger asking for a total budget above 0 was refused (`budget_too_high`) | up to 20 USD per trigger | `=0` |
| `PROACTIVE_MAX_PER_HOUR` | a recipient without a limit of their own got no proactive message | six per hour | `=0` |
| `LLM_MODEL_DISCOVERY_INTERVAL_MS` | provider model lists were read at boot only | they are re-read every six hours | `=0` |
| `FACT_CHECK_MAX_RETRIES` | no correction retry (value written when the fact check is first installed) | one retry | `=0` |
| `FACT_CHECK_AMOUNT_TOLERANCE` | amounts had to match exactly (value written when the fact check is first installed) | a tolerance of 0.01 | `=0` |
| `AGENT_TURN_MAX_PER_MINUTE` | no ceiling on kernel-run turns per agent | 60 per minute | `=0` |
| `AGENT_TOMBSTONE_RETENTION_DAYS` | a deleted agent could be purged without confirmation at once | only after 30 days | `=0` |

`WS_SESSION_FRAME_RECHECK_MS` already took a blank as unset. `TOPIC_UPPER_THRESHOLD`,
`TOPIC_LOWER_THRESHOLD` and `GRAPH_EMBEDDING_MAX_CONCURRENT` also accept 0, but reach their
plugin through the environment seeds, which never took a blank as a value (PLG-34). No
Compose file, `render.yaml`, Fly config or `kernel/.env.example` in the repository sets a
numeric setting to a blank.
