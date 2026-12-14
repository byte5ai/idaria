### Changed — a local account's API key no longer holds every access scope (2026-12-14)

**Owner decision on #2852 (AUT-50, ADR 0424).** A local-password account counts as an
administrator for access scopes in the browser and as originator of work it set up there
(routines; workflow steps run no scoped tool yet), as before. Its API keys no longer do: an unattended run started through
the key of a local account (a key turn, the public MCP server, a routine a key turn created)
holds only the scopes its owner is bound to, so a leaked local key cannot read every scope. A
key of an Entra account that is active and on the allow-list keeps the administrator standing.
ADR 0424 and AUT-50 now state this (the ADR text said "only in the browser"); the security
architecture notes it under access scopes. Operators whose local-account keys run scoped tools
bind the scopes to that account's `user:<e-mail>`. No configuration changes.
