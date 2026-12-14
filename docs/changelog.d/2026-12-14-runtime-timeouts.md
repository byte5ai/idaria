### Fixed — MCP timeout values warn, transcription cap has a real timer (2026-12-14)

An invalid `IDARIA_MCP_CALL_TIMEOUT_MS` or `IDARIA_MCP_CALL_MAX_TOTAL_TIMEOUT_MS` (not a number, negative or `0`) still
falls back to its default, but now logs a warning that names the variable and the value, once per value, like the
dispatch timeout (#2827, TRN-19). The per-call cap of a transcription stream is now enforced by a wall-clock timer: a
provider that goes silent, or a consumer still busy with a piece, no longer keeps the session past the cap: the timer
aborts the provider's `opts.signal` (linked to the caller's), stops its stream and bills the cap's minutes once, instead
of the cap being checked only when the next piece arrives. A consumer that stops early ends the provider stream, and
caps above Node's timer limit no longer fire at once (#2836, MOD-22). No environment variable changes.
