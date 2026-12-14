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
out-of-range value still stops the boot. An instance that relied on `FOO=` to get 0 has to
write `FOO=0`. Rule DEP-18 in `docs/areas/deployment.md`, test
`test/configEmptyNumericEnv.test.ts` (#2970). No migration, no new setting.
