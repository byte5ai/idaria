### Changed — kernel turn state is written only by holders the kernel built (ADR 0447, #2722, 2026-12-09)

The kernel takes a one-time mark at boot and stamps the holders its own wiring builds; holder
slots of the kernel turn state writers refuse an object without that mark
(`NotKernelBuiltError`, code `holder_not_kernel_built`, plus a folded audit log line). The bundled
agent runtime gets the mark as the bundled-only service `kernelBuiltMark`. The CLI tool call
binding is read only while the kernel's turn record agrees with the turn it was bound in (or,
for a binding made outside an agent turn, while no turn is open). The MCP grant policy graph, the
access scope answers, the plugin egress guard and the pending MCP input store are set through
boot handles; their resets and the model gateway reset are no longer exported. A guard test
checks the import graph of the built kernel. ADR 0447 and ADR 0442 are accepted; ADR 0447
rule 5 partially supersedes ADR 0409 rule 1, its identity change follows separately.
