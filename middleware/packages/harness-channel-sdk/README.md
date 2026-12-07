# `@idaria/channel-sdk`

The contracts every idaria channel plugin (Teams, Slack, Telegram, WhatsApp, Discord, custom
webhooks) compiles against: `ChannelPlugin`, `CoreApi`, `IncomingTurn`, `ChannelUserRef`,
`PlatformIdentity`, the outgoing-message contracts and a few pure helpers.

A channel plugin takes this package from npm as a `devDependency` with an exact version, next to
`@idaria/plugin-api` (ADR 0405), and keeps both as `peerDependencies` and `external` in its bundle.
At runtime the plugin always uses the host's copy; the npm package is for compiling and testing
only. A version on npm never changes its content, so a change here needs a version bump.

The declarations reference `express` types: a plugin that compiles against them also needs
`@types/express` as a `devDependency`.

Source and issues: [byte5ai/idaria](https://github.com/byte5ai/idaria), directory
`middleware/packages/harness-channel-sdk`. MIT licensed.
