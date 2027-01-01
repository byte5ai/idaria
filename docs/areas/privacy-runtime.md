# Privacy — rules (agent names, disclosure frequency, the CLI runtime, replayed rendered answers, other holdings)

<!-- Part 9 of the privacy spec; see privacy.md for the parts and the "Tested by" form. -->

**Code:** `…/harness-plugin-privacy-shield/src/{ownNames,storedTextScope}.ts`, `kernel/src/auth/humanNameDirectory.ts`,
`…/harness-channel-sdk/src/disclosureFrequency.ts`, `…/harness-agent-runtime/src/{cliTurnPrivacy,cliCallerPrivacy}.ts`,
`…/harness-plugin-fast-lane/src/{exampleMasking,answerCache,storedTextPrivacy}.ts`,
`…/harness-agent-runtime-extras/src/renderedAnswerReplay.ts`
**Decisions:** [ADR-0492](../adr/0492-a-replayed-rendered-answer-reaches-the-model-as-its-model-view.md) replayed rendered answers

## Agent names

<a id="prv-33"></a>**PRV-33** — A detected span is exempt from masking only when it equals an agent's name exactly (case,
surrounding whitespace and quotes, trailing punctuation ignored; partial names and possessives stay masked; names under
2 characters ignored); the administrator's terms always win; exempt names are not booked. Human veto: `humanNames@1` is fed
from active users, each `display_name` and every word of it (words under 2 characters dropped, punctuation stripped);
a name a human bears is never exempt; comparison uses the shield's normalisation; the per-process cache is invalidated on
user change, with a 5-minute TTL; names are never logged. Fail safe: before the first load, after a failed load or
without the service the snapshot is `null` and nothing is exempt; a turn reads the roster once. Every turn and every
background job applies the same rule. Accepted by the owner: a person without an idaria login who bears an agent's name
exactly is unmasked; a disabled colleague's name is no longer protected.
*Source: ADR 0036.*
Tested by: `test/privacyAgentOwnNames.test.ts` › leaves the agent's own name in recalled context unmasked and unbooked · exempts the name with trailing punctuation and in another case · exempts the name in surrounding quotes · does not exempt a longer name that only contains an own name · keeps a possessive of the own name masked · ignores own names shorter than two characters · lets the administrator deny-list win over an own name
Tested by: `test/privacyRosterAgentNames.test.ts` › a roster name only exempts an exact match: a longer name stays masked · the administrator deny-list still wins in a stored-text scope · compares like the guard: quotes and punctuation do not get a name past the human veto · is null while the human names are not known: no agent name is exempt · a turn reads the roster once: a change mid-turn does not unmask what the turn masked · a missing, unknown or failing roster exempts only the turn's own names · a job over an agent's turn books no span for the agent's name, a human stays masked · A's turn keeps B's name, B's turn keeps A's name; a human is masked on both sides
Tested by: `test/humanNamesFromUsers.test.ts` › splits a display name into the full name and its words · handles "Last, First" by stripping the punctuation around words · exempts "Karen" again when the user Karen Müller is disabled · picks up a user change after invalidation · reloads after the TTL and serves the last snapshot meanwhile · turns unknown after a failed load and never logs a name · is unknown before the first load completes
Tested by: `test/humanNamesFromUsers.pg.test.ts` › follows renames and OIDC upserts, and forgets a deleted user · exempts "Karen" again when that user is disabled, and masks on re-enable
Tested by: `test/humanNamesRegistryWiring.test.ts` › yields null (unknown) while humanNames@1 is not published · exempts no own name when the service is missing · exempts no own name while the directory is not loaded

## Disclosure frequency and classification labels

<a id="prv-34"></a>**PRV-34** — Agents are humanised transparently, never deceptively: AI disclosure as the EU AI Act
requires, in the most discreet form the channel offers. The structured field is on every answer; how often visible
markers appear is an administrator setting: `channel_default` (default; the line on the first answer of a chat
scope and channel chips on every answer), `per_answer`, `per_chat` (the first answer of an agent, a speaker
change, and after a pause, default 60 minutes); a publisher without the field counts as `channel_default`; any doubt (no
scope, no store, a throwing store) shows the marker. With the fact check on, a non-streamed answer goes out once
through the same delivery step as without it, notices included. A capability result's label carries the privacy field
classification; a label is lowered only by a named deterministic transformation, Privacy Shield masking being one:
masked fields add no classification label. A turn gets `classification:personal` when a result passed the shield raw
(administrator bypass), unless the tool is cleared: its registration declares `publicResults` (Web Search), or the
field classification holds fields of the tool and every one is `confirmed` or `auto_approved`. A tool of an MCP server
and a tool that declares `piiFields` (on its registration or its helper wrapper) are never cleared. The turn is stored
as unprotected either way ([PRV-3](privacy.md#prv-3)). The result is not read; the classification is answered from a
list in memory that is reloaded at most once a minute and clears no tool before its first load, after a failed load or
without a Postgres store; a privacy handle that cannot tell counts every bypass as personal. A tool
call refused at the integration egress writes one log line `[discretion] refused` with the tool, the target system, the
reason codes and the classification that was not accepted, never a context or scope label. Accepted
([ADR-0494](../adr/0494-a-bypassed-result-is-personal-unless-cleared.md)): `publicResults` is the plugin author's
unchecked word, and a field taken back keeps its tool cleared for up to a minute.
*Source: ADR 0013; ADR 0019; ADR 0021; ADR 0494.*
Tested by: `test/channelSdkPlainText.test.ts` › channel_default is today: line on the first answer, chip on every answer · per_answer marks every answer · per_chat marks the first answer, a speaker change and a pause
Tested by: `test/aiDisclosure644.test.ts` › the fact check delivers the same way: line once, in shadow and enforce (#3197)
Tested by: `test/aiDisclosure.test.ts` › the structured field rides EVERY turn, even when the line is not folded · AC2: off is honoured only through explicit administrator configuration
Tested by: `test/aiDisclosureFrequencySetup.test.ts` › treats a publisher without the field as channel_default
Tested by: `test/discretion/fieldRights.test.ts` › criterion 18: a classification label passes the people egress only with every reader's field right · criterion 18: under an administrator bypass the model gets the field only when every member may know it
Tested by: `test/discretion/bypassedResultLabel.test.ts` › a plugin tool without declared personal fields is not personal; declared fields and MCP servers are · a bypass of an MCP server is marked as one; a plugin setting is not · the handle reports the bypass, and personal data only when a noted result was personal · a bypassed result without personal fields adds only the source label · a bypassed personal result adds classification:personal · a handle that cannot tell counts every bypass as personal · a bypassed web search leaves the turn without a classification label; declared fields add it · a refusal logs the tool, the target and the classification, never a context key

## The subscription-CLI runtime

<a id="prv-35"></a>**PRV-35** — A subscription-CLI turn under a shield is masked before the spawn: the user message and
the steering hint under `mask_user_prompt`, recalled context always, the replayed history as context (a blocked replay
mask drops the whole replay); a blocked mask ends the turn with the privacy notice before any spawn, and the turn still
finalizes. The v4 verb and render tools are served over the loopback server by the turn's handle and the system prompt
carries the data-plane directive; a data tool's input gets surrogates restored (tools on model input keep them), every
result is re-masked and interned through the ambient handle. The stream is restored only up to a cut after which no
surrogate can be open (the last line break, or whitespace at least 96 characters back whose restored prefix agrees; a
surrogate is never split); a room that may not see personal fields gets surrogates; `done` is authoritative. The final
answer is the server render when one ran, restored, persisted restored, checked by the people egress; the privacy evidence rides
`done`. A CLI helper asked inside a shielded turn is not an admin job: it masks its prompt through the caller's
handle without restoring, gets the v4 verbs but not `v4_render_answer`, gets surrogates restored in tool inputs and
results re-masked, and is not spawned when the caller handle cannot mask its prompt. Routine deliveries joined as
chat context are masked like the user's message (origin `context`); a block that cannot be masked is dropped
with a text-free log line and the turn runs; on the CLI the block is its own `System Hint:` line with role markers
neutralised. Accepted: the stream holds back up to a line or 96 characters; the CLI's own `tool_use` events show
placeholders.
*Source: ADR 0195; ADR 0196; ADR 0268; ADR 0244; ADR 0278.*
Tested by: `test/cliBridge/cliPrivacyMasking.test.ts` › masks the prompt before the spawn and restores the stream and the answer · ends a turn with a blocked mask with the notice, before any spawn, and finalizes · a masked recall block alone brings the replayed-answer note · restores a surrogate split across chunks as a whole · never cuts a long line inside a multi-word surrogate · releases text before the holdback on long lines · a helper asked inside a shielded turn masks through the caller handle and does not restore · a helper whose prompt the caller handle cannot mask is not spawned · a helper under a caller handle with the v4 data plane gets the helper directive (#2301)
Tested by: `test/cliBridge/cliHelperCallerV4Tools2301.test.ts` › offers the v4 verb tools without the render tool · serves v4 verbs through the caller handle and refuses the render · restores surrogates in tool inputs and re-masks the result · keeps the surrogates for a tool that runs on model input
Tested by: `test/chatContextHint.test.ts` › masks the block through the turn · drops a block whose masking is blocked, and one whose masking throws — the turn goes on · passes the block through unprotected turns and ignores an empty one
Tested by: none for the loopback re-mask on the main turn and the CLI `System Hint:` line

## Replayed rendered answers

<a id="prv-69"></a>**PRV-69** — A turn that hands out a `v4_render_answer` answer under a session scope records the
delivered text (restored, as returned) beside its model view (`renderedAnswerReplay`): `modelText`
([PRV-36](#prv-36)) with its prompt surrogates restored, or, from a provider that reports none, the prose and the kernel
line `RENDERED_ANSWER_ROWS_WITHHELD`. Nothing is recorded when both texts are equal. Before the free-text mask
([PRV-7](privacy-shield.md#prv-7)), every answer a channel replays in `priorTurns` (in-process and subscription CLI,
with or without a handle on the replaying turn) is compared with the rendered answers of its scope: the delivered text
is replaced by the model view wherever it stands; after that, each line that equals a line of a delivered text missing
from its model view is replaced by the model view's line at the same position, or by `[masked]` when the line counts
differ. A replaced answer brings the note of [PRV-41](privacy-shield.md#prv-41). The topic classifier gets the previous
answer the same way, looked up in every scope. The record is process memory: 20 rendered answers per scope, 1,000
scopes, oldest dropped first. Accepted: a channel history that outlives the process, a channel that rewrites lines
instead of adding them, and a rendered answer older than the record are not recognized; turns stored before this rule
keep what a model read on a follow-up turn.
*Source: [ADR 0492](../adr/0492-a-replayed-rendered-answer-reaches-the-model-as-its-model-view.md).*
Tested by: `test/renderedAnswerReplay.test.ts` › replaces the delivered text as a whole · finds the delivered text between text the channel added · replaces the value lines of a rendered answer the channel changed · masks the value lines of an answer whose cells break lines · leaves an answer that is no rendered answer of the chat as it is · looks in every chat when the caller names none · keeps nothing for an answer that equals its model view · drops the oldest rendered answer of a chat and the chat written longest ago
Tested by: `test/agentRuntime/replayedRenderedAnswer.test.ts` › buffered: the follow-up turn carries no value the digest hid · streaming: the same · a streamed render is remembered like a buffered one · MUTATION CHECK: without the record the replayed table reaches the model
Tested by: `test/cliBridge/cliChatAgent.test.ts` › replays a server-rendered answer of the caller as its model view
Tested by: `test/topicDetector.test.ts` › hands the classifier a server-rendered previous answer as its model view
Tested by: none for the provider without `modelText`

## Other holdings

<a id="prv-36"></a>**PRV-36** — For every `v4_render_answer` the provider sets `modelText`: the same prose, labels, rank
column, truncation footer and unrendered-column note as `text`, safe cells as rendered and every cell of a masked column
as `[masked]`; several renders join it only when each has one. `crm.lead` is a person model; CRM results and write
previews pass the shield. A transcript is untrusted input that passes the masking of every model call site
([PRV-19](privacy-exemptions.md#prv-19)); producing it sends raw audio to the consented provider. A plugin tool's effect
for the egress is `write` for a declared write capability, else what it declared at registration, else `unknown`; an MCP
tool is `write` unless it has `readOnlyHint`; a kernel tool belongs to no system unless it declares one. Fast-lane
stored text: a learned example question is masked through the stored-text scope before it is stored, every surrogate
becoming a typed placeholder (`{{person}}`, …), and no privacy service, a blocked or degraded run, or a name detector
that fails its canary means no example; the answer cache stores a question shape and literal-stripped plan only when the
shield finds no personal data in the rest (no shield, nothing stored; never rows, a logged question or a slot value);
fast-model calls before the turn's handle exists go through the stored-text scope and run only on outcome `masked`.
*Source: ADR 0432 (item 1); ADR 0421 (rule 8); ADR 0087; ADR 0299; ADR 0074.*
Tested by: `test/privacyV4MaterializerModelView2598.test.ts` › table: masked column as [masked] in every row, safe columns and prose as rendered · list and scalar follow the same rule · a render of safe columns only is the same text; an empty one too · keeps the truncation footer of a capped render · joins model views like texts, and only when every render has one · the rendered answer the kernel takes carries the model view
Tested by: `idaria-integration-odoo: tests/crmReadResult.test.ts` › the CRM odoo_execute takes with_ids: false and keeps the declared PII columns
Tested by: `test/privacyInternPolicy.test.ts` › prompt-masks a transcript of an upload from this turn · keeps a transcript of any other stored file interned
Tested by: `test/discretion/registeredToolEffect2338.test.ts` › Diagrams declares nothing in its manifest: its effect follows the Kroki endpoint at activation · a web-chat turn with a label from another conversation may export; an undeclared tool may not
Tested by: `test/fastLaneAnswerCache.test.ts` › nothing personal is persisted: no slot value, no raw question · personal data outside the slots, or no privacy shield → not stored (failure-closed)
Tested by: none for `crm.lead` as a person model and for learned-example masking

<a id="prv-67"></a>**PRV-67** — `humanNames@1` is registered before plugin activation and attached to the users table once the
database is up, which starts the first load. `UserStore.onChange` fires after `create`, `createFirstAdmin`,
`upsertOidcIdentity`, an `update` that changes display name or status, and a successful `deleteById` (never on
`markLoginNow`); a throwing listener is logged and never fails the committed write. An invalidation reloads at once and
one arriving during a load triggers another; until it lands the last snapshot is served, but a failed load drops it to
`null`. Writes to `users` outside `UserStore` (another process, manual SQL) are seen only after the 5-minute TTL.
*Source: ADR 0036.*
Tested by: `test/humanNamesFromUsers.test.ts` › is unknown before the first load completes · picks up a user change after invalidation · reloads again when a change lands during a running load · reloads after the TTL and serves the last snapshot meanwhile · turns unknown after a failed load and never logs a name
Tested by: none for which `UserStore` writes notify and for the listener failure

<a id="prv-68"></a>**PRV-68** — Model calls the shield does not cover, by design: embeddings of stored turns and memories
(real values, the raw MCP results of [PRV-58](privacy.md#prv-58) included) and the recall query, which is the user's real
message (term extraction, query embedding and full-text query must match stored real values; only the relevance judge
gets the wire variant and the recalled block is masked before the model reads it); what the inconsistency and topic
detectors embed; images attached to a turn, sent as image blocks (the shield masks text only); the `onBeforeTurn` payload,
the user's message as written once its mask passed (the plan-runner's gate and planner send it through `ctx.llm`,
inside a shielded turn the turn's masked values always, detector hits only with `mask_user_prompt`,
[PRV-7](privacy-shield.md#prv-7)); and `ctx.llm` outside a turn. Local embedding adapters embed in-tenant.
*Source: ADR 0095.*
Tested by: none
