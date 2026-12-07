### Added — operator grant for kernel capabilities a plugin runs without an agent (2026-12-07)

A plugin can ask in `permissions.kernel_capabilities` (grant ids `kernel:<capability>`) to
run a kernel capability through `ctx.tools.invoke` when no agent is behind the call, for
example from a job. The request grants nothing: the operator grants each capability for that
plugin on the plugin's consent surface, next to `sql` and `public_paths`
(`GET|PUT /api/v1/admin/runtime/installed/:id/grants`, field `kernel_capabilities`, audited as
`plugin.grants_change`). Only the code sandbox (`kernel:sandbox`) can be granted for now; other
entries are dropped with a warning when the manifest is read
([ADR-0407](../adr/0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md),
#2417).

An update whose new version asks for a capability the installed one did not needs the update
confirmation (`package.archetype_confirmation_required`, reason `adds_kernel_capabilities`);
confirming the update grants nothing. A grant survives a version change only for a capability
both versions declare; when the clean-up cannot be written the ingest fails
(`package.grant_cleanup_failed`). Uninstall removes all grants. A missing grant never stops the
plugin from activating. Granting `kernel:sandbox` means code execution in a sandbox of the
plugin's own, with the network reach of the sandbox profile.

**Migration 0137 `plugin_kernel_capability_grants`** adds one table (plugin, capability, who
granted it, when). Additive and idempotent.
