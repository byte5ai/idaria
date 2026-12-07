# `@idaria/llm-provider-api`

The versioned, SDK-free contract for idaria model provider plugins: the neutral DTOs
(`ChatMessage` content parts, `ToolSpec`, `LlmRequest`/`LlmResponse`, usage), the `LlmProvider`
interface, the model-registry types, the provider descriptor and the `LlmAdapter` contract a
wire-format adapter implements. No runtime dependencies.

A provider plugin takes this package from npm as a `devDependency` with an exact version
(ADR 0405) and keeps it as a `peerDependency`. At runtime the plugin always uses the host's copy;
the npm package is for compiling and testing only. A version on npm never changes its content, so
a change here needs a version bump.

Source and issues: [byte5ai/idaria](https://github.com/byte5ai/idaria), directory
`middleware/packages/llm-provider-api`. MIT licensed.
