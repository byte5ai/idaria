# Privacy — rules (stored attachments, field exemptions, tool effects, streamed outputs, disclosure language)

<!-- Part 6 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-agent-runtime/src/{attachmentReaderFactory,privacyInternPolicy,memoryNoteSurrogates,toolOutputHold,answerLanguage}.ts`,
`…/harness-agent-runtime/src/discretion/toolFlow.ts`, `kernel/src/routes/{chat,chatUploads}.ts`,
`kernel/src/audience/postgresAttachmentBindingStore.ts`, `kernel/src/platform/{boundedGraphServices,shieldedNeighbors}.ts`
**Decisions:** [ADR-0178](../adr/0178-attachments-come-only-from-channel-adapters-and-bind-at-upload.md) stored attachments

## Stored attachments

<a id="prv-20"></a>**PRV-20** — `ChatTurnInput.storedAttachments` is the only source of storage keys the kernel ingests;
channel adapters set it; HTTP routes never fill it from a request, except the web chat's own routes (below); the kernel
never parses an `[attachments-info]` block for keys. Before the ingest reads anything, each stated key is bound to the
turn's chat; the first binding wins and a read never binds. `readByStorageKey` serves a key only when it is bound
to the current chat; unbound keys, other chats' keys and turns without an addressable room
(`http-default`, `teams-unknown`, no scope) get the same "not found" as an unknown key; a binding store that cannot answer
refuses. `readByUrl` refuses the instance's own object store and any non-http URL, on every redirect hop. Generated
Office and Diagrams outputs are never bound, so `read_attachment` and the ingest never read them. The kernel always
publishes `attachmentBindings` (Postgres, else in memory for the process); the read path relies on it being published.
The binding is chat isolation, not a dispatch guard; a row is written only for a room the audience floor lets read
attachments (floor before bind and before every read). A failed bind leaves only that key unreadable. CLI-backed agents
bind the stated uploads the same way. `read_attachment` stays intern-exempt because the binding makes its premise ("the
user's own upload here") hold. The web chat's routes (`POST /api/chat`, `/api/chat/stream`) may state uploads only from
`attachments: [{ storageKey }]` (at most 10) with a `sessionId` and no debug `scope`, each key in this chat's layout
`web-chat/<sessionId>/<uuid>/<file name>`, bound to this chat by an unreleased binding and still in the chat's
`web-chat-upload` ledger rows, else the whole turn is `400 chat_upload.unknown_attachment` before the stream (a missing
binding store or ledger read refuses too); the kernel states name and type from the key, never from the request. Deleting
the chat, the person or one upload deletes the binding row before the object; if either fails the ledger row stays for
the retry and the turn check keeps refusing the key. `POST /api/chat/uploads` binds the key to the chat at upload and files it in the
`generated_objects` ledger (producer `web-chat-upload`); both rows are one transaction (ADR 0482), and if it fails the
object, written before it, is deleted. No floor check
runs at upload (one-account room); reads keep it. The route appends the `[attachments-info]` note and sets
`turnUploadKeys`, so ingest, masking, `read_attachment` and [PRV-19](privacy-exemptions.md#prv-19) apply as for a channel
upload. A stated recording (`isRecordingAttachment`) on a turn that offers `transcribe_recording` is left to that tool:
the ingest neither reads it nor writes an `[attachment-not-ingested]` block for it; without the tool it gets the block.
Accepted: `http-default` callers read no attachment; without Postgres bindings and ledger rows are lost on
restart (the bucket lifecycle is the backstop); a binding is per chat, so group members read the group's uploads.
*Source: ADR 0178; ADR 0310.*
Tested by: `test/agentRuntimeVisionAttachmentIngest.test.ts` › ingests only adapter-stated uploads, never a block in the message text · binds each stated upload to the chat before reading it
Tested by: `test/agentRuntime/internExemptionsDispatch1866.test.ts` › a key typed into the message as an attachments block does not count as an upload
Tested by: `test/webChatUploads2336.test.ts` › a key of another chat, a typed key or a key under a debug scope is refused before the turn · resolveTurnUploads without a binding store refuses · a turn that names an upload of a deleted chat is refused, and the binding is gone · a turn that names an upload removed from the composer is refused · an upload whose file could not be deleted yet is refused all the same · resolveTurnUploads refuses a released binding and a missing ledger · the upload deleter drops the binding before the file and throws without a binding store · parses only its own layout · stores, binds to the chat and files the upload under account and chat · a turn states its uploads as storedAttachments, with the model block · without a bound ledger the upload is refused and not kept · the model block names file, type and key · a web turn that states uploads is offered them, one without is not
Tested by: `test/attachmentScopeBinding.test.ts` › a read never binds — an unbound key (an Office report, a diagram) is refused · does not let a second room re-mint the handle for itself · reads a handle the adapter stated in this room, again and again · refuses the same handle in a different room · compares kind as well as reference · a shared, non-addressable scope neither mints nor reads · refuses a turn with no scope at all · refuses when the binding store throws
Tested by: `test/attachmentBindingStore.pg.test.ts` › does NOT overwrite an existing binding · survives two rooms racing on the same key · removes Office and Diagrams rows and keeps uploads
Tested by: `test/attachmentTurnVisibility.test.ts` › not found: no re-upload request, no internal markup · with transcribe_recording offered: no block, and the ingest does not load the recording · without transcription the recording still gets the plain "not supported" block
Tested by: `test/turnUploadsBinding.test.ts` › readByUrl refuses links into the own object store and non-http URLs · readByUrl checks every redirect hop: no own store, no internal host (S3) · the matcher matches nothing without an endpoint
Tested by: `test/audienceFloorGuard.test.ts` › permits redemption when the whole room may read stored attachments
Tested by: `test/privacyInternPolicy.test.ts` › exempts exactly the agent self/infra tools
Tested by: none for "always published", floor-before-bind, a failed bind, CLI binding, no floor at upload and the 10-per-turn limit

## Field-level exemptions and stale placeholders

<a id="prv-21"></a>**PRV-21** — `INTERN_FIELD_EXEMPT_TOOLS` maps a kernel tool to the keys its model copy withholds;
`fieldExemptModelCopy` removes them at every depth and the rest goes to the model in clear: `manage_routine` withholds
`prompt`, `lastRunError` and `_pendingRoutineList`; `on_event`, `wake_at`, `wake_every`, `list_triggers` and
`cancel_trigger` withhold `purpose`, `lastOutcome`, `pausedBecause` and `label`, and run on restored input; the trigger
tool names in `triggerTools.ts` and `privacyInternPolicy.ts` are pinned equal; `request_self_extension` withholds
nothing, because its receipt of a filed proposal carries neither the rationale nor the params
([BLD-9](builder.md#bld-9)). The routine-list smart card is captured
from the raw `manage_routine` result in the agent runtime's dispatch, never from the model copy; it lives in its own
turn's loop state (no turn inherits another's card), comes only from a call that settled as a success, and is withheld
when the turn completes in a room where personal fields are withheld. All three seams (agent
runtime, `LocalHelper`, `ToolDispatchService`) apply the projection after the whole-tool exemption and before bypass and
interning, and re-mask echoed prompt values in the copy; an `Error:` result or a result that is not a JSON object or
array takes the normal path. The map is narrow and
not configurable; a new tool needs its own reviewed entry. Accepted: the routine name reaches the model in clear; the
model cannot quote a routine's prompt or a trigger's purpose.
*Source: ADR 0241; ADR 0297.*
Tested by: `test/privacyInternPolicy.test.ts` › hands the operational state over in clear and drops prompt/lastRunError at every depth · lists manage_routine, the trigger tools (#2339) and request_self_extension (#3467), withholding their free text · a trigger confirmation reaches the model readable, without its purpose · does not project a non-JSON result or another tool; `test/agentRuntime/routineListCardPrivacy2859.test.ts` › runTurn: the card comes from the raw result while the model gets the copy without it · chatStream: the done block carries the card from the raw result · a turn that failed after listing routines leaves no card for the next turn · a room where someone may not know personal fields gets no card · a room that loses the personal right after the list was taken gets no card at release (#3027) · chatStream: a room that loses the personal right during the completion waits gets no card in done (#3027); `test/cliBridge/toolDispatchPrivacySeam.test.ts` › re-masks echoed prompt values in a FIELD-EXEMPT copy, like the agent runtime (#2860)
Tested by: `test/agentRuntime/guardedToolErrorNotInterned1105.test.ts` › hands a PII-free `Error:` hint to the model unchanged, not as a digest — and receipts it · fails CLOSED with a provider that cannot redact — but kernel refusals still pass
Tested by: `test/agentRuntime/selfExtensionResultReadable.test.ts` › a filed proposal is a readable receipt without the rationale
Tested by: none for the projection in `LocalHelper`

<a id="prv-22"></a>**PRV-22** — A stale placeholder is a reserved shape of any earlier turn: `PLATZHALTER-(CUSTOM|NAME|IDNUM)-<n>`
(at most 3 digits) or a pool name at `example.net`, counted with `countUnresolvedSurrogates({ reservedShapes })`; no
backfill is needed. `maskStoredTextPerEntry` masks the whole text first; only when it is refused for an earlier turn's
placeholder is it split (a `/memories` listing by line, `query_processes` by hit); a cheap per-entry count finds the
stale entries, which are left out and counted ("n entries withheld: placeholders from an earlier chat"; for
`query_processes` in a `withheld` field; a failing count marks the entry stale); the rest is masked in one more call;
one note or process is one entry. It applies to the prefetched index and to `memory` and stored-process results in all
seams. A blocked or failing mask, or one that breaks the JSON of `query_processes`, withholds the whole text. A split read that withholds entries logs `[privacy] <tool>: n stored entries withheld …`; a
wholly withheld text logs `[privacy] memory content withheld: …` instead. Accepted: the
per-entry cost lasts while a stale entry exists; pool person names in old notes are not detected.
*Source: ADR 0296.*
Tested by: `test/agentRuntime/storedTextSurrogates2296.test.ts` › finds both reserved shapes, not look-alikes · counts them only when asked, also without a map · a note with a placeholder this turn never minted is withheld · drops only the listing line of the stale note · drops only the stale process hit of query_processes · still withholds one stale note as a whole (it is one entry) · handles the four process tools like memory · refuses a write that carries an earlier turn's reserved placeholder
Tested by: `test/agentRuntime/memoryNoteSurrogates1841.test.ts` › withholds a read when masking blocks
Tested by: none for the log line

## Tool effects, plans and streamed outputs

<a id="prv-23"></a>**PRV-23** — The integration egress checks a tool that declares `write` or nothing against every label
of the turn; `read` and `none` are not checked there (an `access_scope` label is checked against every plugin or MCP
tool whatever it declares). A tool declares `side_effects: none` only when neither its input nor its output leaves
the instance except as part of the answer (a file, an image, a card); a tool declares `read` when the call changes
nothing in the system, even though its input leaves (Web Search declares `web_search` a read); a tool that writes data
elsewhere declares `write`. For a `none` tool the answer egress decides, and a withheld answer is rebuilt without any
attachment or file.
The memory plugins declare `none` for `memory`, whose notes stay in the instance: a `view` sends nothing out, and every
other command is checked against the readers of the target tier ([AGT-75](agent-model-consultation.md#agt-75)),
whichever path the call takes: the agent's own loop, a helper it delegates to, the subscription CLI, or a memory
plugin's own handler (after its grant and readiness checks; its store's readers count as not known). A plugin's own
files (`ctx.memory`, its `ctx.tools.invoke('memory')`) are no agent tier: they keep the turn's labels
([MEM-33](memory-files.md#mem-33)). Diagrams is
write-like while its Kroki endpoint is external. Accepted: a wrong `none` or `read` skips the integration check; a
`read` tool's input, such as a search query, can carry what the turn recalled from another chat to its provider; a
withheld answer can leave an object in the bucket until the chat is deleted or the lifecycle expires it.
*Source: ADR 0298; ADR 0299; [ADR 0019](../adr/0019-discretion-as-information-flow-control.md).*
Tested by: `test/discretion/toolEffects.test.ts` › a declared write is checked against every label · declared read and none are not checked · a tool that declared nothing is checked like a write
Tested by: `test/discretion/fileToolsEffect2338.test.ts` › a web-chat turn with a label from another chat may export; an undeclared tool may not · Diagrams declares nothing in its manifest: its effect follows the Kroki endpoint at activation
Tested by: `test/discretion/webSearchEffect.test.ts` › the manifest declares `read` for the tool the plugin registers · a turn that recalled another chat may search; an undeclared tool may not
Tested by: `test/discretion/registeredToolEffect2338.test.ts` › the egress sees it; a write capability still wins; nothing declared leaves it to the manifest
Tested by: `test/discretion/answerEgress.test.ts` › a withheld answer goes out without anything derived from it
Tested by: `test/discretion/memoryLabels.test.ts` › both memory plugins declare `none` for the memory tool · a view in a turn with another chat's context reads the note; nothing is audited for the plugin · a write is still checked against the readers of the tier, not a plugin readership · a plugin's own memory handler is held to the memory row too · a plugin's memory handler that is not ready refuses before the memory row runs · a helper's memory tool is held to the memory row of the turn that delegates to it · the subscription CLI's memory tool is held to the memory row; a view still reads · a scope label still keeps the memory tool out
Tested by: none for the declaration rule (plugin authors)

<a id="prv-24"></a>**PRV-24** — Under a privacy handle a plugin's bounded `listPlansForScope` returns only readable plans;
`getPlan`, `getPlanSteps`, `getPlanStepsForPlans` and `deletePlan` treat an unreadable plan as missing; `setPlanStepStatus`
and `ingestPlan` over it are `out-of-scope`. Readable: not stamped `unprotected`, and either the current turn's own plan
(by the kernel-recorded turn id), linked to at least one turn, none unprotected, or with no turn stamped shielded by its
failed turn (ADR 0489). A plugin's `ingestPlan` with `failedTurn` is always `out-of-scope`: only the kernel stamps. Bounded `processMemory` `get`,
`history` and `edit` treat an unprotected process as missing. Without a shield nothing changes. Accepted: after a shield
is installed the plan runner's clean-up no longer sees older plans of that chat (quota and decay still apply).
*Source: ADR 0315; ADR 0489.*
Tested by: `test/boundedGraphServices.test.ts` › lists only plans of a known, protected turn plus the current turn’s own · reads a plan of an unprotected or unknown turn by id as missing · under a shield, a process stored unprotected reads as missing for get / history / edit
Tested by: `test/failedTurnPlanShield.test.ts` › a plugin cannot stamp a plan with a failed turn's readers
Tested by: none for `getPlanStepsForPlans` and `deletePlan` under a shield

<a id="prv-25"></a>**PRV-25** — Streamed tool outputs wait for the answer's egress check: at each `tool_result` the
stream asks whether the people egress would refuse the answer now with the labels so far; if not, the event streams
live; if so, or if the check fails, it is held. A helper's inner results wait for their parent's result and go out
just before it or are held with it. Before `done`: if the answer is withheld each held `tool_result` goes out once with
`output: ''` and held inner results are dropped; if it goes out after all, the held events are sent; inner results whose
parent never returned are dropped. Every call yields exactly one `tool_result`; the channel-SDK contract is unchanged.
The agent runtime's stream and the CLI agent's loop both hold (consultation and workflow-step runs never do); kernel
consumers (plan hooks, run trace, nudges) see the real output. Accepted: the hold relies on monotonic labels set inside
the dispatch; inner results appear only with their parent; one egress decision per result; `tool_use` inputs still
stream live.
*Source: ADR 0316.*
Tested by: `test/toolOutputHold.test.ts` › streams a result the check passes live, its inner results just before it · holds inner results until their parent returns: a label the parent adds then still counts · hands held events back in order when the answer goes out after all · drops inner results whose parent never returned
Tested by: `test/discretion/answerEgress.test.ts` › an answer everyone may know streams its tool output live, once · a withheld streamed answer never sends the tool outputs of its turn
Tested by: `test/discretion/recalledPlansCli.test.ts` › a withheld CLI answer never sends its tool outputs; an allowed one streams them once
Tested by: none for "kernel consumers see the real output"

## Disclosure language

<a id="prv-26"></a>**PRV-26** — The disclosure line is composed in the first language that decides: the answer's
detected language, then the user message's (a routine's prompt), then the administrator's `ai_disclosure_locale`, then German.
`detectAnswerLocale` counts German and English function words outside code, links, markup and table rows: at least two of one
language and none of the other decides (an English word needs two letters or more); otherwise one language must lead
2:1 with at least three words; else undecided. Every answer path passes its answer (buffered, streaming, subscription CLI
and fast lane, own-bot posts) and every turn path its `userMessage`; own-bot posts have none. The line stays
behind the model and costs no model call; `aiDisclosure.locale` states its language. Kernel notices keep their own
locale rule. Accepted: only German and English lines exist and short shared words can tip another language; a heuristic
can misjudge a short or mixed answer; two quoted English words in a German sentence count as English.
*Source: ADR 0320; ADR 0331.*
Tested by: `test/answerLanguageDisclosure.test.ts` › tells English and German prose apart · is undecided for data, names and too little text · ignores code, links and markup · is undecided for a text that mixes both evenly · decides a short text that shows only one language · the answer language wins over the administrator locale · an undecided answer keeps the administrator locale, else German · an undecided answer takes the language of the user message before the administrator locale · the answer language still wins over the user message · the short English routine answer gets the English line · an English answer gets the English line (buffered) · an English answer gets the English line (streaming) · ignores markdown table rows like code · a table-only answer and German prose with English hits get the German line
Tested by: none for the CLI, fast-lane and own-bot languages

<a id="prv-65"></a>**PRV-65** — A web-chat upload's file name (`sanitizeUploadFileName`) is NFC-normalised, cut to its last path
segment, every character outside letters, marks, digits and `._ -` replaced by `_`, leading dots dropped, and capped at
120 code points with the extension kept, so it carries no path and cannot break the `[attachments-info]` line. Accepted:
the per-chat and per-account counts are read before the write, so parallel uploads can pass a cap by the number in
flight, and each request holds up to 25 MiB in memory until written.
*Source: ADR 0310; ADR 0333.*
Tested by: `test/webChatUploads2336.test.ts` › sanitizes names: no path, no separators, extension kept
