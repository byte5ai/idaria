### Added — builder specs declare access scopes for tools and pages (ADR 0424)

A builder spec declares access scopes in `permissions.access_scopes` (`id`, `label`, `reason`,
the kernel's grammar and limits) and names them on `tools[].access_scope` and
`ui_routes[].access_scope`. `lint_spec` and codegen refuse a scope that is not declared, a scope
declared twice, and a page whose `data_binding` tool has a scope the page does not carry. Codegen
writes the declaration to the manifest and raises `compat.core` to `>=1.135.0 <2.0`. A generated
plugin registers a scoped tool with `accessScope` (from the codegen-managed `accessScopes.ts`, never
from slot code) and guards a scoped page, in the browser and in the Teams tab, with
`ctx.accessScopes.routeCallerHolds` on every request (`403 access.scope_required` otherwise); on a
host without `ctx.accessScopes` it registers neither. The boilerplate's type mirror gains
`accessScopes`, `RouteRegisterOptions.scope` and `ToolRegistrationOptions.accessScope`. The builder
prompt explains the fields and uses `res.partner` instead of an HR model in its `odoo.client`
example. The builder preview still registers no routes and ignores tool options (follow-up).
