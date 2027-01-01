# Agent model — rules (consultation, discretion, identity judge)

<!-- Part 2 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `kernel/src/consultation` (broker, delivery, texts), `kernel/src/discretion`,
`kernel/packages/harness-agent-runtime/src/consultation`, `…/src/discretion`,
`…/src/identityGuard`, `kernel/src/routes/adminConsultation.ts`
**Decisions:** [ADR-0018](../adr/0018-consultation-instead-of-delegation.md) consultation instead of
delegation, [ADR-0019](../adr/0019-discretion-as-information-flow-control.md) discretion as
information flow control, [ADR-0013](../adr/0013-speaker-stamping-and-identity-guard.md) identity
guard

## Consultation

<a id="agt-56"></a>**AGT-56** — An agent reaches another agent's envelope only by consultation: the
harness tool `consult(agent, request)`. Depth is at most 1 (no consultation inside a consultation
run); per-turn and per-day budgets apply (the day budget is atomic with the call ledger
`agent_consultation_calls`); a call times out (default 120 s). Moderators neither consult nor are
consulted.
*Source: ADR 0018.*

<a id="agt-57"></a>**AGT-57** — Outside a team ([AGT-86](agent-model-teams.md#agt-86)) a consultation
needs both switches, `may_consult` on the asker and `consultable` on the target (both default off),
and a directed grant `agent_consultation_grants (from_agent_id, to_agent_id, channel_scope,
allowed_capabilities, memory_access, disclosure, max_calls_per_turn, max_calls_per_day, via_team)` ([AGT-189](agent-model-teams.md#agt-189)). Grants are
administrator-managed, audited on both agents (`agent.consultation_change`) and read fresh per call, so
a revocation takes effect on the next call. `allowed_capabilities` defaults to none; `memory_access`
is `none` (default) or `discreet`. A moderator can neither hold nor be the target of a grant
(`409 blueprint_omits`). Conductor discussions and relays need the same grants (see the conductor
spec).
*Source: ADR 0018.*

<a id="agt-58"></a>**AGT-58** — The consulted agent B runs with its own identity, instructions, skills
and model. Outside a team its data access is the intersection of the grant's
`allowed_capabilities`, B's grants, the asker A's grants and the audience's rights. B writes nothing
to its memory from a consultation; with `discreet` it may read its memory bounded by A's audience.
Base modules count as held by both agents for the flow rule. B's cost is recorded under B's own
turn and linked to A's turn; `agentsConsulted` stays as the trace summary.
*Source: ADR 0018; ADR 0387.*

<a id="agt-59"></a>**AGT-59** — A consultation needs an active audience floor; without one it is
refused: the broker answers the typed `consult` result
`no_audience_floor`; the `consult` tool checks the turn's floor first and, without one, returns a fixed refusal text
before the broker is called.
*Source: ADR 0018.*

<a id="agt-60"></a>**AGT-60** — Two views of B's answer: the user view (Privacy Shield restored,
audience-checked), delivered as B's contribution, and a masked model view for A. A server-rendered
answer's wire answer is its model view (`PrivacyRenderedAnswer.modelText`); a rendered failure or a
render without `modelText` keeps the closing text; a member on the subscription CLI exports no wire
answer. Outside a team the wire answer is also the `redacted` view the people see.
*Source: ADR 0018; ADR 0432 items 2, 4, 5.*

<a id="agt-61"></a>**AGT-61** — Precondition, checked before B runs and before any budget is used: B is
connected to A's chat when (a) it is the web chat of a signed-in account (a routine
delivering into the web chat does not count), or (b) it is a group chat in a messenger
whose channel posts as a named identity (`supports.asChannelKey`), B has its own provisioned bot
and that bot is in the chat (Teams: a row in `teams_chat_refs`; other channels: the
bot can read the roster as itself). Everything else, and everything undeterminable, is not
connected. The shared default bot is never an identity of its own; there is no consultation in a
one-to-one messenger chat, and an instance with one Teams bot has none in Teams (accepted). Inside a team
none of this refuses, a one-to-one chat included ([AGT-188](agent-model-teams.md#agt-188)).
*Source: ADR 0379 item 1; ADR 0490.*

<a id="agt-62"></a>**AGT-62** — Refusals are typed `consult` results. `not_connected`,
`not_consultable`, `no_grant` and `channel_not_granted` carry the reason and what the person can do
(write to B, add B, use the web chat) only when B is available to the routed sender; otherwise, and
with an unknown sender, A gets `COLLEAGUE_HIDDEN_MESSAGE` (no name, no cause). A explains and never
answers in B's place.
*Source: ADR 0379 item 2.*

<a id="agt-63"></a>**AGT-63** — With a routed sender (set for web chat and messenger turns and around
a channel's own service), `consult` offers only colleagues available to that sender, built per
turn; with none left, `consult` is not offered. A granted colleague the sender may not address is
refused `not_available` with `COLLEAGUE_HIDDEN_MESSAGE` before any switch, grant or connection of B
is looked up. `unknown_agent` and `blueprint` also answer with `COLLEAGUE_HIDDEN_MESSAGE`; the
reason stays in the log. A turn without a routed sender (trigger, routine, API) consults by the
grant alone and its refusals stay hidden. Accepted: a grant does nothing for people B is not
available to, and the tool list (and the prompt cache) differs per sender.
*Source: ADR 0382 items 1–5.*

<a id="agt-64"></a>**AGT-64** — Delivery: in a messenger the kernel posts B's answer through B's own
bot while A's turn runs, B's words only, with the AI marking of every own-bot post; in the web
chat the contribution travels on the answer and is shown as B's own message. `SemanticAnswer.
contributions: [{ id, speaker, text, status }]` lists only what the kernel did not post (web
contributions and failures); no renderer puts a delivered contribution inside A's message; A refers
to it only by id.
*Source: ADR 0379 items 4–5.*

<a id="agt-65"></a>**AGT-65** — Failure: when B's run fails, B's bot says B could not answer; when B's
post does not arrive, A gets neither B's text nor its labels and the failure line goes out with A's
answer (a partial split delivery says so). What B's bot posts for B is a first-person kernel
template; a third-person line about B appears only with A's answer. A failure is never dropped,
also when A's answer is withheld; B's words never go out under A. An answer refused by B's own
identity guard or fact check is a failure.
*Source: ADR 0379 item 6.*

<a id="agt-66"></a>**AGT-66** — One request, one set of contributions: a fact-check re-entry replays
`consult` without running it; an answer the fact check blocked keeps the contributions; an answer refused
by discretion keeps only the failure lines.
*Source: ADR 0379 item 7.*

<a id="agt-67"></a>**AGT-67** — B's message leaves before A's answer is checked; what the broker
delivers has passed the `agent` egress rule with the readers of A's room, at least as strict as the
`people` egress there. Accepted: B's message can appear although A's answer is withheld afterwards;
in Slack B answers in the channel, not the thread; in a Teams channel thread B's bot needs a
reference to that thread.
*Source: ADR 0379.*

<a id="agt-180"></a>**AGT-180** — `consult` is offered only while the broker lists a colleague (from a snapshot refreshed
in the background once older than 30 s, a failed refresh keeping what it had not yet reloaded (new grant pairs with old team pairs when only the team read fails), and after every administrator
consultation or team change; every call re-checks the grant fresh) and the agent is not answering a consultation
itself. The per-turn slot is reserved before the tool's first `await` (parallel calls see each other; a refusal gives it
back); the day count and the ledger row `agent_consultation_calls` (`from_turn_id`, status `running`) are written in one
transaction under a `pg_advisory_xact_lock` per pair; a later update sets `to_turn_id` and status `delivered`,
`withheld` or `failed`; its failure is logged, and a row still `running` an hour after B's deadline (a failed update
or a crash) ends `failed` (`abandoned`) at the next snapshot refresh. The prompt names the
colleagues of active pairs (moderators and disabled agents left out); a change of that list rebuilds the agent
(`consultation_colleagues`); a grant change notifies `agents_changed`.
*Source: ADR 0018.*
Tested by: `test/consultation/consultToolBudget.test.ts`, `test/consultation/consultationColleagues.test.ts`

<a id="agt-181"></a>**AGT-181** — B runs inside the consultation scope: no memory writes, calendar, choice card,
follow-up or roster tool and no `consult`; recall and the knowledge graph only with `discreet` and only when B runs
`members` context memory, bounded by A's audience; no `sessionScope`, so nothing is logged, ingested or promoted, and no
fast lane; B starts with A's labels and gets A's request with restored values, except where
[AGT-78](#agt-78) narrows the labels or [AGT-92](agent-model-teams.md#agt-92) sends the person's message with the chat's
labels only; the user id passes only with
`discreet`; B's clock reads in A's person's zone. After the deadline B gets no tool and its answer is discarded (a
`failed` contribution). Disclosure: `existence` posts the kernel's fixed text as B's message; `none` asks B again with
no tool and no memory, so withheld and absent look alike; `redacted` without a shield on B's run falls back to
`existence`.
*Source: ADR 0018; ADR 0019.*
Tested by: `test/consultation/consultationEnvelope.test.ts` › the colleague is not offered and cannot run a system outside the envelope · a consult without an active audience floor is refused before the broker runs
Tested by: `test/consultation/consultationPrivacyViews.test.ts`

## Identity judge in consultations

<a id="agt-68"></a>**AGT-68** — After a consultation A may answer `NO_REPLY` or state the bare fact
that B answered; the deterministic layer does not block that fact as a whole sentence; anything
attributed to B stays blocked unless the team rules of [AGT-91](agent-model-teams.md#agt-91) apply.
After text the model layer looked at, the rest goes to the judge with the whole answer, in portions
of at least 1,500 characters (`JUDGED_PORTION_CHARS`) and at the end; after any `consult` in the
turn the whole answer is judged. The judge gets the names of colleagues asked or mentioned in the
whole turn, from the agent directory only; a `consult` argument naming no listed colleague counts as
"a colleague". The judge passes "the agent saying it could not ask a colleague or that a colleague
could not answer, without what the colleague would have said".
*Source: ADR 0379 item 8; ADR 0387 item 8.*

<a id="agt-69"></a>**AGT-69** — The judge reads long text in windows of 8,000 characters
(`JUDGE_WINDOW_CHARS`), starting with the last 8,000, neighbours sharing 2,000
(`JUDGE_WINDOW_OVERLAP_CHARS`); up to 8,000 characters is one window. Windows are judged in
parallel: one BLOCK blocks; one error or a reply without a verdict fails the check closed as
`unavailable`. Its instructions say the text may be an excerpt. Streaming passes `checkFrom` (where
unjudged text starts, on the safe side); windows reach back to it minus the overlap. At most 8
windows per check (`MAX_JUDGE_WINDOWS`, about 50,000 new characters); a longer text gets no verdict,
fails closed and makes no model call. Every window call is recorded as `identity-guard` usage. The
judge timeout is 8 s (`IDENTITY_GUARD_JUDGE_TIMEOUT_MS`).
*Source: ADR 0383 items 1–4; ADR 0013.*

<a id="agt-70"></a>**AGT-70** — Accepted by the owner: long texts cost several judge calls and the
false-block chance grows with the windows; more than about 50,000 new characters in a judged turn
are withheld; only Haiku 4.5 and Sonnet 5.5 were measured as judges; an attribution whose subject
stands more than 2,000 characters back reaches the judge without that sentence.
*Source: ADR 0383.*

<a id="agt-71"></a>**AGT-71** — A draft the identity guard blocks gets one rewrite before the notice.
Before a turn ends with text (not silence, a tool call or the forced last round) the agent runtime
asks the turn's `AnswerRecordGate` (`offerIdentityRewrite`). Streaming checks what the sentence
gate decided plus the held tail (or the whole draft if nothing streamed through the gate);
non-streaming checks the whole draft and reuses a pass for the same delivered text. Only `blocked`
is rewritten; `unavailable` keeps the notice. One rewrite per turn, also across fact-check re-entries;
none once the turn has run 60 s (`IDENTITY_REWRITE_MAX_TURN_MS`) or used its budget. The rewrite
passes the guard like any answer (the judge is not told it is a rewrite); a second block sends the
notice.
*Source: ADR 0391 items 1–4; ADR 0013.*

<a id="agt-72"></a>**AGT-72** — The rewrite instruction (`identityRewriteInstruction`) is fixed and
marked as a system check: the answer was not delivered, for one of four fixed reasons (human claim,
another agent's identity, quoting or reporting someone's words, the judge's general finding); speak
only for yourself; use `consult` where offered or say you cannot answer for a colleague, never what
they would answer; do not repeat the draft or mention the check. No name, no draft word and no judge
reason reach it; the draft stays only in the turn's model context and is never stored. A streamed
draft is retracted first (`text_retract`), the gate restarts, and the client ends with the rewrite
only. The record carries the delivered or withheld rewrite's verdict with `firstDraft` (`outcome:
'blocked'`, layer, latency, rule); the log names `rewrite=asked`, `rewrite requested`, and
`rewrite=kept` or `rewrite=withheld`; a withheld rewrite stays out of memory like a withheld draft.
Accepted: one more model round and guard check per blocked turn; the fast lane, moderators and
fixed answers keep the straight-to-notice path.
*Source: ADR 0391 items 5–7.*

## Discretion

<a id="agt-73"></a>**AGT-73** — Labels are set at every entry point: memory entries (context tier and
key plus the labels of their sources), capability results (source system, grant, principals, field
classification), messages (chat and members) and contributions of other agents (their
labels). Label kinds are `context`, `source`, `classification` and `access_scope`. Instructions and
skills carry no label. Accepted by the owner: administrator-authored configuration is unlabelled; a
classification for instructions and skills is not built.
*Source: ADR 0019; ADR 0424 point 10.*

<a id="agt-74"></a>**AGT-74** — The turn's label set is the union of everything read in the turn;
every output carries the whole set (strictest wins). Labels persist transitively into memory,
history, summaries and protocols. A label is lowered only by a named deterministic transformation
(Privacy Shield masking, a deterministic aggregate) or by the writing-team-member start of AGT-78.
If an egress fails the rule, the output is refused whole or regenerated from permitted context,
never redacted afterwards.
*Source: ADR 0019; ADR 0431.*

<a id="agt-75"></a>**AGT-75** — The deterministic flow rule at every egress: `people` (every reader of
the target chat may know it, under the audience floor; a source read through the agent's
team must still be reachable, else `team_source_unreachable`); `agent` (the receiver's grants and
every reader of its chat); `memory` (every reader of the target tier, the context-memory
ACL write rules); `integration` (for a tool that declares `write` or nothing, [PRV-23](privacy-attachments.md#prv-23):
the integration's declared readership; an undeclared integration gets no restricted or classified
data and nothing from another chat that not everyone may read, a chat of the same person included).
A declared readership lets another chat's context through only when its reader set lies within that
chat's readers; to cover every person's own chats only an empty set (`{"kind":"set","ids":[]}`) does,
and `everyone` is refused as `integration_readership`. A refused tool call's text, which the model and the trace see,
ends with `Reason for the administrator:`, its reason codes and the system; never a label key.
*Source: ADR 0019; ADR 0387 item 9.*
Tested by: `test/discretion/webSearchEffect.test.ts` › no readership declared: `integration_undeclared` and the system, never the label key · a readership wider than the recalled chat: `integration_readership`

<a id="agt-76"></a>**AGT-76** — Disclosure levels per grant and classification: `full`, `redacted`,
`aggregate` (deterministic only), `existence`, `none`; an unset level is `none`, and at `none` the
answer is indistinguishable from "no such information". Defaults: the context-memory ACL is on for
every agent in mode `members`; `off` needs `shared: true` and is refused `409
context_memory_required` while the agent holds any enabled capability grant; consultation grants
default to `none`.
*Source: ADR 0019.*

<a id="agt-77"></a>**AGT-77** — Every blocked and allowed cross-context flow is audited with labels,
never with content. Accepted by the owner: transitive labels make long chats progressively
stricter; administrators must declare integration readership to send restricted data out.
*Source: ADR 0019.*

<a id="agt-184"></a>**AGT-184** — A change of an agent's consultation switches, of a grant or of an integration's
readership commits with its audit rows in one transaction ([AUT-114](auth-api.md#aut-114)). Before the audit's `before`
is read the step locks what it changes: the agent's row for the switches, a transaction-scoped advisory lock on the pair
for a grant (its removal too) and on the integration for a readership (the first write has no row to lock), so a
concurrent change of the same target waits and its audit row names the real predecessor. After the commit and before the answer the
readership snapshot is re-read. A re-read that fails does not fail the request, since the change is committed; the
integration then counts as restricted, readable by nobody and accepting nothing until a read succeeds, instead of by
its old declaration. A read that began before a committed change never publishes: it neither replaces the snapshot of
that change nor reopens an integration closed this way. A failed periodic refresh without a preceding write keeps the
last snapshot.
*Source: ADR 0019; ADR 0034; ADR 0482.*
Tested by: `test/agentAdminTransaction.pg.test.ts` › a concurrent change waits for the first, so its audit row names the real predecessor · a readership whose refresh cannot read fails closed instead of keeping the old declaration · a readership written in a step is in the snapshot when the answer arrives · a grant upsert behind a removal of the same pair reads no grant as its predecessor
Tested by: `test/discretion/readershipSnapshot.test.ts` › a read begun before a committed change does not reopen the integration its failed re-read closed · a read begun before a committed change does not replace the snapshot that change published · a change overtaken by a later change reads again and publishes both · a failed periodic read without a preceding change keeps the last snapshot
Tested by: `test/consultation/adminConsultationRouter.test.ts` › readership: a refresh that could not read does not turn the committed change into an error

<a id="agt-78"></a>**AGT-78** — Only in a team consultation (lead → direct member) whose member can
write: the member starts with the lead's label set minus every `context` label whose key is not the
current chat (`request.contextKey`); `source` and `classification` labels stay; without a
current key nothing is dropped. "Can write" means the member holds at least one enabled plugin
grant whose manifest declares a tool with `side_effects: write`, read fresh per call from the
manifest; base modules, switched-off grants, plugins without declared effects or not in the catalog
do not count; without the dependency no member counts as writing. Once a member counts as writing,
every integration egress of its run sees the narrowed set. MCP tools of the member's own grants are
not offered in a consultation run. This exception covers this one egress and is no precedent.
*Source: ADR 0431 items 1–3.*

<a id="agt-79"></a>**AGT-79** — The inbound check runs first, on the full set; knowledge from another
chat passes only when every reader of this room may know it, else `readers_not_covered`.
The writing member is asked with the lead's wording, except where [AGT-92](agent-model-teams.md#agt-92) applies. When labels were
dropped, one discretion audit row records `egress: 'agent'`, `allowed: true`, the member slug, the
dropped label ids and `violations: write_member_current_chat`. Everything else of the run is
unchanged: labels it reads join and are checked at its write; its answer back passes the `agent`
egress; its own message passes the room's `people` egress; it writes no memory through `memory`;
what it stores with labels keeps the dropped labels (`keptLabels`). The lead keeps its full set.
Accepted by the owner: recalled knowledge in the lead's wording can reach an integration with wider
readers, bounded by the inbound check, the kept labels and the integration's own confirmation; the
audit names dropped labels, not what was written; a member whose writes are undeclared is not
narrowed, and its writes through a lead that recalled stay refused.
*Source: ADR 0431 items 4–8.*

<a id="agt-182"></a>**AGT-182** — A turn's own context label is keyed `<channelType>:<chat>` with the room as
readers; a turn without origin that has an owner (web chat, API) is keyed `owner:<userId>` with the owner as its only
reader. A tool result labels its system (`restricted` where the administrator declared it so). An answer the people
egress refuses leaves a session row without the answer text, its masked twin and colleague contributions (`withoutAnswer`);
other fields stay; the web chat mirror stores the
replacement line (`transcriptAnswer`) as `assistantMessage`.
*Source: ADR 0019.*
Tested by: `test/discretion/answerEgress.test.ts` › a web-chat turn (no origin) keeps its owner as its one reader · an answer carrying a narrower room is refused as a whole and never stored

<a id="agt-183"></a>**AGT-183** — An integration's readership is a row of `integration_readerships` (`sensitivity`
`internal`|`restricted`, `readers` everyone or a set, accepted systems and classifications), managed by `GET
/api/v1/admin/discretion/readerships` and `PUT|DELETE …/:integration`, audited `discretion.readership_change`. The
admin UI shows, declares and removes it in the pane "Readership" on an installed plugin's page; it explains that only
an empty reader set lets every person's own chats through ([AGT-75](#agt-75)). Checked against a fresh read of the row,
it asks first before a change that lets more reach the system or its results reach other systems (a first
declaration, fewer readers, a newly accepted system or classification, `restricted` made `internal`) and before
removing a `restricted` declaration, since an undeclared system counts as internal. Until the
declarations were read once (no pool, first read failed) every integration counts as `restricted` with unknown readers;
a failed refresh keeps the last snapshot. Switches and grants are managed by `GET|PUT
/api/v1/admin/agents/:slug/consultation` (`consultable`, `mayConsult`, grants both ways) and `PUT|DELETE
…/consultation/grants/:to`.
*Source: ADR 0019; ADR 0018.*
Tested by: `test/consultation/adminConsultationRouter.test.ts`, `test/consultation/consultationEnvelope.test.ts` › an undeclared integration receives nothing restricted; a turn without a discretion state is not checked
Tested by: idaria-admin `src/features/plugins/readership-pane.test.ts` › declares nobody as readers after asking first · saves a narrower readership without asking · removes a declaration

## Contributions in later turns

<a id="agt-114"></a>**AGT-114** — For every delivered contribution of a turn the kernel notes what the
asking agent's model got back from `consult`, after that turn's own shield: a team member's readable
wording (redacted by the lead's shield, at most 4,000 characters), otherwise only the fact that the
colleague answered. Never kept: the restored text the person got, a failed contribution, anything
from the colleague's side. Speaker and id come from the kernel's own contribution header; at most 8
entries per turn. The entry is written only when the turn keeps a label set; it goes with an answer
the people egress refuses; an answer the identity guard withheld loses its text and keeps the entry.
*Source: ADR 0390 items 1, 3.*

<a id="agt-115"></a>**AGT-115** — Only the context tail of the same chat shows the entry, under
its turn and apart from the agent's answer, framed as the colleague's own message and data, not the
agent's words (wording indented, at most 1,500 characters; in compact mode, above 100 candidates, 160
characters on one line). An entry without wording says the message was delivered and is not
readable. Recall from other chats never shows it. The tail shows an entry only under a turn
whose label set is known (a failed lookup shows none); those labels join the reading turn, and
[AGT-93](agent-model-teams.md#agt-93) applies to `viaTeam` sources. When the tail shows a wording, the judge gets it as one extra
`teamKnowledge` piece ("Earlier message of <name> in this chat", newest first, cut at
8,000 characters). A fact-check re-entry that replays `consult` adds the labels the first run added.
Nothing else changes: no agent receives another agent's channel messages except as the chat history a
channel replays, where an answer another agent gave is that agent's message, never the agent's own
([CHN-47](channels-adapters.md#chn-47)).
*Source: ADR 0390 items 4–7.*

<a id="agt-116"></a>**AGT-116** — Accepted by the owner: the redacted wording stays in the lead's
context for up to `context_tail_size` later turns (default 10) and is stored until purge; missed free
text stays missed; framed text can still mislead later turns; a contribution resting on no system
the lead lacks stays visible after the member left; a gone basis hides the whole earlier turn; an
unreadable contribution is known only as a fact; a renamed agent keeps its old name in old turns;
what a member wrote when addressed directly is not in the lead's context; the judge's reference is
cut at its bound.
*Source: ADR 0390.*
