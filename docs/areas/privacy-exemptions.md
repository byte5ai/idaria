# Privacy — rules (public MCP results, memory notes, exemptions per operation and upload)

<!-- Part 5 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `kernel/src/mcp/{publicMcpPrivacy,publicMcpServer,wirePublicMcp}.ts`,
`…/harness-agent-runtime/src/{privacyInternPolicy,memoryNoteSurrogates,handlerPrivacyScope,toolDispatchService}.ts`

## Public MCP results

<a id="prv-16"></a>**PRV-16** — On the public MCP endpoint an unmasked tool result is refused, never served; the stricter
rule lives only at the endpoint, and the chat path and `ToolDispatchService` keep their parity behaviour. A masking
failure discards the result and answers JSON-RPC `-32603` ("privacy masking failed … discarded"), audited as a failed
call; a sibling tool is still served. Every other result that did not cross the boundary is refused with `-32603`
("privacy masking did not run"), a non-string or origin-less result included; it is served only when masked or
result-checked, dispatcher-authored, an idempotent replay, or a tool-reported error; a refused result is not replayed.
The administrator bypass is pinned off here. Intern-exempt tools, tools with exempt operations and field-exempt tools are
removed at the allow-list for `tools/list` and `tools/call` whatever a binding lists; the file producers
`render_diagram`, `create_xlsx`, `create_docx` are served only when `checkResult` finds the result clean (no span,
detector not degraded). With no privacy provider, `tools/call` refuses (`-32603`, audited "privacy provider absent")
and `tools/list` still works, unless `PUBLIC_MCP_ALLOW_WITHOUT_PRIVACY_MASKING` (default `false`, only for tools that
provably carry no personal data) sends results out unchanged. Without the gate no handler runs: the endpoint's
dispatcher requires a privacy handle, and the server refuses a dispatcher that cannot take the gate. A throwing handler is
answered with the dispatcher's withheld notice (exception class, sanitised code, request id); a returned tool error
(`Error:` text, connect prompt) is answered as `isError: true` with `toolReportedErrorMessage(name)` only, logged "tool
reported an error", and never retained for idempotency. Helpers inside a tool run under the same gate
(`forNestedCalls()`): inner results are interned before their model sees them, the bypass stays off, and nested masking
does not count as masking the call's result. Accepted: callers get identity-free digests; a provider outage fails every
call; some chat tools are unavailable here by construction.
*Source: ADR 0142; ADR 0212; ADR 0241; ADR 0271; ADR 0297.*
Tested by: `test/cliBridge/toolDispatchPrivacySeam.test.ts` › leaves the result UNCHANGED when no privacy provider is installed
Tested by: `test/publicMcp/publicMcpPrivacy.e2e.test.ts` › refuses the call when the privacy provider throws — and never returns the raw result · still serves a SIBLING tool when masking fails for only one of them · audits a masking failure as a failed call · does not let a refused unmasked result be replayed on retry · ignores an administrator per-plugin privacy bypass · never lists an intern-exempt tool even when the administrator allowlisted it · refuses to CALL an intern-exempt tool even when the administrator allowlisted it · the exemption list this relies on is non-empty and contains `memory` · withholds the message of a NATIVE tool that THROWS · withholds the message of a DOMAIN tool that THROWS too · audits a throwing tool as a failed call · never serves a RETURNED `Error:` text — answers a generic isError result · masks PII out of a read tool result before it reaches the wire
Tested by: `test/publicMcp/publicMcpPrivacyGate.test.ts` › a nested masking failure fails the whole call closed · keeps the administrator bypass off and serves no tool-error text · masks through the provider, but nested masking does not set masked()
Tested by: `test/publicMcp/publicMcpMaskingAssertion.test.ts` › REFUSES a result that never crossed the boundary · refuses an ORIGIN-LESS unmasked result too · refuses a handler that returns a NON-STRING · audits a skipped boundary distinctly from a FAILED one · does not fire when no privacy provider is installed and the administrator opted out · refuses when the dispatcher never installs the handle at all · still serves the withheld ERROR notice from a throwing tool · serves an unmasked ERROR result only as a generic tool error, never its text
Tested by: `test/privacyInternPolicy.test.ts` › never serves intern-exempt tools or tools with exempt operations · serves the file producers behind the per-result check · keeps a field-exempt tool off the public MCP endpoint
Tested by: `test/publicMcp/publicMcpResultCheck.test.ts` › serves a clean result unchanged · refuses the result when the check is not clean
Tested by: `test/publicMcp/publicMcpEndpoint.e2e.test.ts` › refuses tool calls when no privacy provider is installed, but still lists tools
Tested by: `test/publicMcp/publicMcpHelperPrivacy.test.ts` › no privacy provider while masking is required: no model call at all · interns inner tool data before the helper model sees it · withholds an inner tool exception from the helper model · withholds an inner `Error:` text from the helper model · masking inside the helper does not count as masking the endpoint's own result
Tested by: `test/publicMcp/publicMcpWave5Fixes.e2e.test.ts` › a returned tool error is an isError result, audited as "tool reported an error"
Tested by: none for the flag's default and for error results staying out of the idempotency store

## Memory notes and stored processes

<a id="prv-17"></a>**PRV-17** — With `mask_user_prompt` on, in every seam that runs `memory` or the stored-process tools
(`write_process`, `edit_process`, `query_processes`, `run_stored_process`): on write every string of the input is
restored with the turn's full map before the handler runs; a surrogate of the turn or a reserved-shape placeholder of an
earlier turn still present afterwards, or a throwing restore, refuses the call with a PII-free notice and nothing is
stored. On read every result and the prefetched `/memories` index are masked through the reading turn's map (origin
`context`): a value the user named this turn gets this turn's surrogate, another detected value a fresh one; a blocked
or failing mask withholds the text (`internFailedNotice`; the index is skipped). A stored text carrying a surrogate the
reading turn minted, or a reserved shape (`PLATZHALTER-<TYPE>-<n>`, a pool name at `example.net`) of any earlier turn, is
withheld with a notice to treat it as unknown; a listing or `query_processes` result withholds only that entry. With
masking off nothing changes except the echo re-mask on reads. The map stays turn-scoped; there is no persistent
cross-turn map. Accepted by the owner: old notes with pool person names are unrecognisable; a note is only as masked as
the reading turn's mask; each call costs a mask pass; with masking off, surrogates from recalled context can reach a
note.
*Source: ADR 0191; ADR 0296.*
Tested by: `test/agentRuntime/helperToolInputRestore1544.test.ts` › stores a memory note with the user value and re-masks what it reads
Tested by: `test/agentRuntime/storedTextSurrogates2296.test.ts` › handles the four process tools like memory · refuses a write that carries an earlier turn's reserved placeholder · a note with a placeholder this turn never minted is withheld · drops only the listing line of the stale note · drops only the stale process hit of query_processes
Tested by: `test/agentRuntime/memoryNoteSurrogates1841.test.ts` › restores every string of a write · refuses a write whose placeholder restore cannot map · refuses a write when restore throws · stores the user value and reads it back under the reading turn's own placeholder · reads a note about the asked term under that term's placeholder · withholds a read when masking blocks · withholds an old note that carries a placeholder this turn minted for another value · withholds a read that carries a placeholder of this turn · leaves notes untouched with masking off (echo re-mask only)
Tested by: none for the `ToolDispatchService` seam, the index skip and "no persistent map"

## Exemptions per operation and per upload

<a id="prv-18"></a>**PRV-18** — `INTERN_EXEMPT_OPERATIONS` maps a tool to `{ field, operations }`; `isInternExemptCall` is
true for a whole-tool exemption or when `input[field]` is a listed operation; a missing, non-string or unknown operation
is not exempt. The only entry is `query_dataset` with `list_datasets` and `get_schema` (column names and types only; the
stored `sample` is dropped); `query_rows` stays interned. A plugin-provided exempt tool (`render_diagram` from
`@idaria/diagrams`, `create_xlsx`/`create_docx` from `@idaria/plugin-office`) is exempt only when its bundled provider
served the call, else it is interned. Gap: in a helper the parent-grant guard wraps the tool in a new
object, so `LocalHelper` finds no provider and interns the result (the helper gets a digest). Known deviation: see
[#2858](https://github.com/byte5ai/idaria/issues/2858). Every seam with the call's input asks
(agent runtime, `LocalHelper`, `ToolDispatchService`); the lists stay in `privacyInternPolicy.ts`, pinned by a test.
The file producers run on the user's restored values, unlike the other exempt tools, and what they echo is masked
again. Accepted by the owner: dataset and file names the user typed reach the model in clear; column names do too, and a
CSV without a header turns its first row into column names.
*Source: ADR 0197; ADR 0271.*
Tested by: `test/privacyInternPolicy.test.ts` › exempts query_dataset metadata operations, never query_rows · fails closed on a missing or malformed operation · does not grant an operation of one tool to another · keeps whole-tool exemptions independent of the input · is exempt when its provider served the call, interned otherwise · allowlist contents are exactly the documented set (no drift) · lists exactly the documented operations (no drift) · exempts exactly the agent self/infra tools · runs file producers on restored values, scaffolding on the model input
Tested by: `test/agentRuntime/internExemptionsDispatch1866.test.ts` › a render_diagram another plugin registered is interned like any tool · list_datasets: every dataset name and file name in clear · query_rows stays interned · hands the model the diagram metadata and the handler the restored title
Tested by: none for the `LocalHelper` and `ToolDispatchService` seams and for dropping `sample`

<a id="prv-19"></a>**PRV-19** — A transcript of the user's own upload is prompt-masked, not interned:
`PROMPT_MASKED_UPLOAD_TOOLS` maps `transcribe_recording` to its `storage_key`; the call counts only when the key is one
of this turn's uploads as the channel stated them (`ChatTurnInput.storedAttachments`); a key typed into the message
never counts. Such a result goes through `maskUserPrompt` with origin `context`: PII spans become the turn's surrogates
while prompt masking is on, the answer gets the real values back; a blocked mask withholds the result
(`internFailedNotice`); its `Error:` text is redacted like an exempt tool's. Any other key is interned, and the
helper and plugin seams always intern (only the agent runtime knows the turn's uploads). For an agent with
`upload_ingest: off`, `transcribe_recording` is not offered. Accepted by the owner: with masking off a transcript reaches
the model as spoken.
*Source: ADR 0198; ADR 0433.*
Tested by: `test/privacyInternPolicy.test.ts` › prompt-masks a transcript of an upload from this turn · keeps a transcript of any other stored file interned · applies to the listed tools only
Tested by: `test/agentRuntime/internExemptionsDispatch1866.test.ts` › a key typed into the message as an attachments block does not count as an upload · the model reads the transcript, its PII spans masked · a transcript of a key that is not an upload of this turn stays interned
Tested by: none for the blocked-mask withhold, the `Error:` redaction, the other seams and the `upload_ingest: off` rule
