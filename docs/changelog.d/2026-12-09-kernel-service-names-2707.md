### Fixed — kernel service names are the kernel's to provide and replace (#2707, ADR 0445) (2026-12-09)

A plugin that is not bundled may no longer `provide` or `replace` a service name the kernel
registers, also before the kernel has registered it during boot. The names are listed in
`KERNEL_PUBLISHED_SERVICE_NAMES` (`middleware/src/platform/kernelServiceNames.ts`), together
with the `subAgent:` names `ctx.subAgent` resolves agents by; the new test
`kernelServiceNames.test.ts` parses every `.provide` call in `middleware/src/` and fails when
the set and the call sites disagree. `provide` and `replace`
judge a versioned key (`name@2`) by its capability name, as `get` does, and a `replace` names
the major the manifest declares; the registry refuses a plugin a versioned key of a name the
kernel decorates (ADR 0408). `turnReceiptStore` joins the bundled-only set (ADR 0444); the
bundled agent runtime keeps writing receipts. `generatedObjects@1` reaches a plugin as a facade
with exactly `record` and `registerDeleter`, bound to the plugin's own id as producer (ADR
0408); the kernel keeps the full registry. No published plugin is affected: none provides a
kernel name or replaces a service outside this repository, and the bundled office and diagram
modules record under their own ids.
