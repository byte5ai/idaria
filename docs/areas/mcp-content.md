# MCP — rules (binary content, images for the model)

<!-- Part 2 of the mcp spec; see mcp.md for the parts. Paths are relative to `kernel/`; `orch` is
`packages/harness-agent-runtime/src`. -->

**Code:** `orch/mcp/mcpBinaryContent.ts`, `orch/mcp/mcpClient.ts`, `orch/agentRuntime.ts` (`dispatchTool`, both tool
loops), `orch/toolResultCap.ts`, `orch/mcpKgIngest.ts`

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
`AgentRuntime.dispatchTool` opens the capture around the dispatch. An MCP result counts as unmasked on two branches
only: the administrator bypass is in force (ADR 0092, after the room's field-rights check) or no Privacy Shield is installed.
Under a shield that masks the server the capture is dropped and the placeholder stays, so switching a server to
"Unmasked" is also what lets its images reach the model. Images are attached only when the agent's vision setting and
the `toolResultImages` capability of the provider this turn runs on (the routed primary or fallback,
`agentRuntimeExecution`) are both true ([MOD-31](models.md#mod-31)); an unknown execution, or a result whose text
starts with `Error:`, attaches none.
*Source: ADR 0272.*

<a id="mcp-13"></a>**MCP-13** — The images travel as `ToolDispatchMeta.modelImages` and are attached, in both tool loops
(`chatInContextInner` and `chatStreamInner`), only to the copy of the `tool_result` pushed into `messages`: the text
first, each attached image's placeholder ending `— attached as an image]`, then one image block per image. Every scan
before and after (nudges, choice cards, routine lists, the MCP input card, the loop guard) keeps reading the text. One
budget holds per provider request: at most 4 images and 8 000 000 decoded bytes across all calls of the batch. Before
the next request, images of earlier iterations go back to text (`stripModelImages`, placeholder
`— shown to the model in an earlier step]`), so an image is sent once; an image whose placeholder the result cap cut is
not attached. Not covered, so they keep the placeholder: helpers (`LocalHelper`), the CLI path, and callers of
`ToolDispatchService` (the public MCP endpoint, loopback). Accepted by the maintainers: a later iteration sees only the
text of an earlier image.
*Source: ADR 0272.*

## Knowledge-graph ingestion

<a id="mcp-58"></a>**MCP-58** — An MCP result goes to the knowledge graph only for a server the administrator flagged
for ingestion (`isMcpServerKgIngest`, the live set the grant policy installs), and only when delivered: never a
replay, a failed call (`Error:` text) or the connect prompt. It is stored only for a turn with a user, owned by the
room's members or else the turn's user (who also form the ACL), when discretion allows the memory write and the
agent's automatic memory is on (ADR 0428). It stores a value-free digest (`mcpObservationDigest`: record, field or
byte counts, no field names) unless the server's privacy bypass is in force for the tool
([PRV-4](privacy.md#prv-4)); then the first 8 000 characters of the raw result, stamped `unprotected`. The write is
fire-and-forget; the discretion and automatic-memory checks before it are awaited inside the dispatch, so they can
delay the call or let its deadline answer instead. The deadline is rechecked after them: a result whose checks finish
after the deadline has answered the caller with its error is not written.
Tested by: `test/agentRuntime/mcpKgIngestPrivacyClamp.test.ts` › #3117 — a result whose checks outlive the dispatch deadline is not stored · stores only the value-free digest for a bypassed server while the clamp is set · control — without the clamp the bypassed server still stores its raw result · #1934 — a failed call is not ingested, bypassed or not · ADR-0428 — with the agent's automatic memory off nothing is stored, bypassed or not · a server that is not bypassed stores the digest with or without the clamp
*Source: ADR 0092; ADR 0428.*
