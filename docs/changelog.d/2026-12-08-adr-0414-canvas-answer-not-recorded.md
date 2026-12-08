### Documented — an LLM-free canvas answer is not a recorded turn (ADR-0414) (2026-12-08)

ADR-0074 said a fast-lane hit is recorded as a turn through the session logger, and that the
canvas runs the same service. The kernel's fast-lane wrapper records its hits; the canvas helper
(`@idaria/ui-orchestrator`) answers its LLM-free turns itself (fast-path hit, row details,
recipe variant, learned in-place plan) and has recorded nothing since ADR-0302 took the session
logger off the `chatAgent@1` bundle (ui-support#11, removed in ui-orchestrator 0.6.2). ADR-0414
records the code as the decision: only the kernel records turns, an LLM-free canvas answer is a
view and not a turn of the agent's record, and recording it later would be a kernel change with
its own ADR. ADR-0074 is superseded in part. ADR-0406 (channel plugins report a failure as a
code and a fixed sentence) and ADR-0409 (a turn's identity is the kernel's) are Accepted. No
code change, no migration.
