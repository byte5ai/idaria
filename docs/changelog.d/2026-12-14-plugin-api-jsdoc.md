### Fixed — plugin-facing doc comments state the current rules (2026-12-14)

The doc comments plugins compile against now say what the kernel does. `ctx.adminSession` no longer
claims that the kernel puts no auth around a plugin router. A `session` route is gated by the
kernel, and `adminSession` is for administrator-only parts of `public` or `custom` routes (PLG-45,
#2799). `turnContext@1.isUnattended()` now says it reads only the kernel's record and can be `true`
outside a turn and in workflow steps (PLG-64, #2801). `@idaria/channel-sdk` 0.5.1 marks
`CoreApi.registerRoute` and `registerRouter` `@deprecated`, and they are removed in 1.0.0 (PLG-48,
#2797), and `@idaria/plugin-api` 2.0.1 carries the two doc fixes. The `ownerId` doc of the model call meter now names the channel plugin as the owner of
inbound processing (#2786). No behaviour changes.
