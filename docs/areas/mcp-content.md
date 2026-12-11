# MCP — rules (binary content, images for the model)

<!-- Part 2 of the mcp spec; see mcp.md for the parts. Paths are relative to `middleware/`; `orch` is
`packages/harness-orchestrator/src`. -->

**Code:** `orch/mcp/mcpBinaryContent.ts`, `orch/mcp/mcpClient.ts`, `orch/orchestrator.ts` (`dispatchTool`, both tool
loops), `orch/toolResultCap.ts`

## Binary content

<a id="mcp-11"></a>**MCP-11** — Base64 never reaches a model as text. An MCP `image` or `audio` block and a `resource`
with a `blob` become the placeholder `[<kind>: <mime type>, <n> bytes — not shown to the model]` (`binary resource`
for a blob; the MIME type is cut to 100 characters; `unknown type` and `unknown size` stand in for missing facts). An
eligible image may in addition be attached as a provider image block (MCP-12); its placeholder then reads
`— attached as an image]`. Every tool result that the Privacy Shield does not intern is cut to one bound, with or
without the shield: [TRN-39](turn-pipeline.md#trn-39).
*Source: ADR 0207; ADR 0272.*

## Images for the model

<a id="mcp-12"></a>**MCP-12** — `recordMcpImages`, called by `McpManager` on a successful, non-error result, collects up
to 4 images per call, of type PNG, JPEG, GIF or WebP, valid base64 and at most 3 750 000 decoded bytes each; anything
else keeps the placeholder of MCP-11, and nothing is downscaled (an image above the limit is not sent).
`Orchestrator.dispatchTool` opens the capture around the dispatch. An MCP result counts as unmasked on two branches
only: the administrator bypass is in force (ADR 0092, after the room's field-rights check) or no Privacy Shield is installed.
Under a shield that masks the server the capture is dropped and the placeholder stays, so switching a server to
"Unmasked" is also what lets its images reach the model. Images are attached only when the agent's vision setting and
the `toolResultImages` capability of the provider this turn runs on (the routed primary or fallback,
`orchestratorExecution`) are both true ([MOD-31](models.md#mod-31)); an unknown execution, or a result whose text
starts with `Error:`, attaches none.
*Source: ADR 0272.*

<a id="mcp-13"></a>**MCP-13** — The images travel as `ToolDispatchMeta.modelImages` and are attached, in both tool loops
(`chatInContextInner` and `chatStreamInner`), only to the copy of the `tool_result` pushed into `messages`: the text
first, each attached image's placeholder ending `— attached as an image]`, then one image block per image. Every scan
before and after (nudges, choice cards, routine lists, the MCP input card, the loop guard) keeps reading the text. One
budget holds per provider request: at most 4 images and 8 000 000 decoded bytes across all calls of the batch. Before
the next request, images of earlier iterations go back to text (`stripModelImages`, placeholder
`— shown to the model in an earlier step]`), so an image is sent once; an image whose placeholder the result cap cut is
not attached. Not covered, so they keep the placeholder: helpers (`LocalSubAgent`), the CLI path, and callers of
`ToolDispatchService` (the public MCP endpoint, loopback). Accepted by the maintainers: a later iteration sees only the
text of an earlier image.
*Source: ADR 0272.*
