### Added — builder specs declare access scopes for tools and pages (ADR 0424)

A builder spec declares access scopes in `permissions.access_scopes` (`id`, `label`, `reason`,
the kernel's grammar and limits, read with the kernel's own `parseAccessScopesDeclaration`) and
names them on `tools[].access_scope`, `external_reads[].access_scope` and
`ui_routes[].access_scope`. `lint_spec` and codegen refuse a declaration the kernel would not
read, a scope that is not declared, a scope declared twice, and a page whose `data_binding` tool
has a scope the page does not carry. Codegen
writes the declaration to the manifest and raises `compat.core` to `>=1.135.0 <2.0`. A generated
plugin registers a scoped tool with `accessScope` (from the codegen-managed `accessScopes.ts`, never
from slot code) and refuses its activation when that map names a tool the toolkit lacks. It guards
a scoped page, in the browser and in the Teams tab, with `ctx.accessScopes.routeCallerHolds` on
every request (`403 access.scope_required` otherwise), and a page runs only tools of its own
scope or none; on a host without `ctx.accessScopes` it registers neither. The boilerplate's type mirror gains
`accessScopes`, `RouteRegisterOptions.scope` and `ToolRegistrationOptions.accessScope`. The builder
prompt explains the fields and uses `res.partner` instead of an HR model in its `odoo.client`
example. In a plugin with access scopes, codegen refuses a slot that registers a tool or route
itself (`slot_registers_unscoped`). The builder preview checks no access scopes, so it registers
neither scoped tools nor scoped pages; they appear in the installed plugin.
