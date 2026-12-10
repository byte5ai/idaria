### Changed — the model gateway's state is private, its setters are boot handles (2026-12-10)

The mode, the kill switches and the ambient context of the model gateway now live in private
variables of `modelCallMeter.ts` (`@idaria/usage-telemetry`) instead of a process-wide slot
(ADR 0450, #2737). `setModelGatewayMode`, `setModelCallHalts` and `setAmbientExecutionContext`
are no longer exports: each is handed out once, to the kernel's boot, to the mirror of the kill
switches and to the agent runtime's plugin module. The slot providers reach through
`admitModelCall()` stays process-wide. The kernel claims it when it loads, and does not start
when the slot already holds a check that is not its own. Nothing changes for plugins and
providers; no listed Hub package uses the state, the slots or the setters.
