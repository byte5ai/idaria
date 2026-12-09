### Docs — ADR 0447 (proposed): only holders the kernel built write kernel turn state (#2722, 2026-12-09)

ADR 0447 records the follow-up of ADR 0442 rule 14: the kernel marks the holders it built
(orchestrator, fast-lane wrapper, tool dispatch service, CLI runtime, verifier service and the
other exported holders) and a
writer of kernel turn state acts only for a marked holder. The MCP grant policy, test resets
of decision state and the pending MCP input store become boot handles, the CLI tool call
binding answers only when the kernel's turn record agrees, and the boot-handle test reads the
import graph from emitted JavaScript. Status `Proposed`; no code change. ADR 0442 gets a status pointer, as does ADR 0409 (rule 1, identity of CLI and fast-lane turns).
