### Conductor agent steps call MCP tools unattended (#2564)

An agent step of a Conductor run now runs its turn with `mcpUnattended` (ADR-0206), as action steps (`mcpActionInvoker`), routines and trigger firings already did. A run has nobody to answer an MCP sign-in or input request. An `auth_required` or `input_required` outcome therefore ends as a typed refusal instead of starting an OAuth flow or parking a question nobody sees. The open turn scope, including its MCP identity, is kept and only gains the flag. ADR-0242 named the Conductor agent step as the next unattended caller.
