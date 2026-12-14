### Fixed — MCP timeout values warn, transcription cap has a real timer (2026-12-14)

An invalid `IDARIA_MCP_CALL_TIMEOUT_MS` or `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` (not a number, negative or `0`) still
falls back to its default, but now logs a warning that names the variable and the value, once per value, like the
dispatch timeout (#2827, TRN-19). The per-call cap of a transcription stream is now enforced by a wall-clock timer: a
provider that goes silent is stopped at the cap and billed the cap's minutes, instead of being checked only when its
next piece arrives (#2836, MOD-22). No environment variable changes.
