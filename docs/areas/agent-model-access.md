# Agent model — rules (tool grants, access scopes in turns, CRM writes)

<!-- Part 6 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `middleware/src/platform/toolInvokeGrant.ts`, `…/harness-orchestrator/src/toolAccessScope.ts`,
`…/harness-orchestrator/src/discretion` (`flowRule.ts`, `toolFlow.ts`), `middleware/src/accessScopes`,
`middleware/src/consultation/consultationBroker.ts`; CRM writes in the plugin repositories
`byte5ai/idaria-integration-odoo` (`src/crm`) and `byte5ai/idaria-agent-odoo-crm`
**Decisions:** [ADR-0393](../adr/0393-a-plugin-runs-a-tool-only-inside-a-grant.md) a plugin runs a tool
only inside a grant, [ADR-0424](../adr/0424-a-plugin-declares-access-scopes-the-operator-binds-them-to-people-and-groups.md)
access scopes, [ADR-0019](../adr/0019-discretion-as-information-flow-control.md) discretion,
[ADR-0005](../adr/0005-two-phase-confirmation-for-writes.md) two-phase confirmation for writes

## Whose grant

<a id="agt-132"></a>**AGT-132** — A tool call that runs for an agent is decided by that agent's grant and
nothing else: the kernel asks the agent's `Orchestrator.isToolGranted`, the same question the tool
loop asks. So the instance default holds only the base modules, a facilitator keeps its stricter rule,
and a tool scoped to another orchestrator is refused. A calling plugin's manifest never widens this:
inside an agent's envelope a plugin has the agent's reach, not its own, and cannot give the agent a
kernel capability or another plugin's tool it was not granted.
*Source: ADR 0393 item 3.*

<a id="agt-133"></a>**AGT-133** — An agent known from kernel code (`actingAgent`) or from the agent turn
lends its reach only to code in its envelope: a plugin it holds (`holdsPlugin`; a base-only agent
holds none) or a system module. Any other plugin with code in that stretch (a turn hook of an
ungranted plugin, a service the fast lane asks) acts on its own account. A consulted agent does not
run in the asker's turn: the kernel leaves the asker's turn (`outsideAgentTurn`) before it asks, and
the consulted agent's own turn opens inside.
*Source: ADR 0393 item 3.*

## Access scopes in turns and runs

<a id="agt-134"></a>**AGT-134** — The agent's grant decides whether an agent has a scoped tool at all;
the access scope is a second condition, never a replacement. A consulted agent's turn, and a helper
or sub-agent working for a turn or run, calls a scoped tool for the readers of the conversation that
asked, or in an unattended run for that run's originator. The consulted agent's audience is taken
from the kernel's record of the asking turn, never from the request; no record means nobody.
*Source: ADR 0424 point 8.*

<a id="agt-135"></a>**AGT-135** — Unattended kind `schedule`: started by the routine runner, in the web
chat and every channel alike; the originator is the routine's creator on record, from the kernel's
record of the creating turn. Unattended kind `trigger`: started by the trigger executor; the
originator recorded at creation is the person in whose turn the agent created it. An `on_event`
firing carries no originator and no readers and runs no scoped tool. Known deviation: see [#2781](https://github.com/byte5ai/idaria/issues/2781).
*Source: ADR 0424 points 8–9.*

<a id="agt-136"></a>**AGT-136** — In an unattended run a scoped tool runs only when the originator holds
the scope now (binding or administrator), asked at every call. An originator who lost the scope, is
disabled or is listed as deprovisioned no longer carries the run; a run whose originator is not on
record or cannot be resolved holds no scope. A plugin cannot declare a run unattended or name its
originator.
*Source: ADR 0424 point 9.*

<a id="agt-137"></a>**AGT-137** — The originator answers for one destination only, fixed at creation
(the chat a routine delivers into, the context a trigger is bound to); every other way out of the run
(a recipient computed during the run, a message or mail a tool sends, a contribution to another
agent, a write to another system) is checked as an egress against the scope. A scoped routine
delivery is flagged `accessScoped` and never read back as context, and a turn that read a scoped tool
is stored tail-only, without recall, embedding or entity capture. Known deviation: see [#2782](https://github.com/byte5ai/idaria/issues/2782).
*Source: ADR 0424 points 9–10.*

<a id="agt-138"></a>**AGT-138** — A scoped tool's result carries the scope as a discretion label (kind
`access_scope`) in the turn's label set. At a later egress every recipient of an answer, post, card,
message or mail must hold the scope, and for a contribution to another agent the readers that agent
answers to. Recipients the kernel cannot enumerate are a refusal; a failing egress is refused whole
or rebuilt from what its recipients may see, never trimmed. A label outlives its declaration: when a
later version drops the scope or the plugin is removed, the label stays and what carries it reaches
administrators only.
*Source: ADR 0424 point 10.*

<a id="agt-139"></a>**AGT-139** — In a turn or run whose label set holds a scope, every tool call that
leaves the kernel (every plugin and MCP tool; purpose and input are not judged) is an egress. It
passes only back into the scope's own system: a tool of the declaring plugin registered with that
same scope. A system whose operator-declared readership holds the scope does not pass. Known
deviation: see [#2783](https://github.com/byte5ai/idaria/issues/2783). Delivery to people always goes through the kernel's send services with
recipients checked.
*Source: ADR 0424 point 10.*

<a id="agt-140"></a>**AGT-140** — Accepted by the owner: labels do not reach the channel's own history,
administrators (who hold every scope), a plugin's own storage, or what was written before the scope
was declared; an unattended run delivers to its fixed destination without checking the readers there
(the run is recorded); once a turn holds a scoped result it cannot call web search, another plugin or
the same plugin under another scope; a conversation that took up a scoped result refuses later
answers built on it once someone without the scope is present; a routine or trigger without a
recorded originator, and every unattended run on an instance without an audit store, cannot use a
scoped tool; today every account is an administrator, so every routine holds every scope.
*Source: ADR 0424.*

## CRM writes

<a id="agt-141"></a>**AGT-141** — CRM writes of `idaria-integration-odoo`, and of every plugin offering
its CRM tools, are two operations only. W1: `crm.lead` `create` with `type = opportunity`, tag
`idaria`, no `stage_id`, `user_id = false`, fields only from the allowlist `name`, `partner_id` (an
existing partner read in the CRM scope), `expected_revenue`, `date_deadline`, `description`. W2:
`message_post` on one existing `crm.lead` with `subtype_xmlid = mail.mt_note`, `message_type =
comment`, no `partner_ids`, no attachments, plain text. The plugin composes the call; the model
supplies values only. Never offered or sent: `mail.mt_comment`, `write`, `unlink`, `action_*`,
`message_post` or `create` on another model, model-written x2many commands. The allowlist is a
constant beside the connection, not a setting; a release may add a descriptive scalar `crm.lead`
field and says so in its changelog; `stage_id`, `probability`, `active`, `user_id`, `team_id` and
other methods stay out. Allowlists, draft store and write call live in one package with the
connection; a plugin offering the tools (`odoo.agentToolkit.crm@1`) cannot widen them through that API (it
runs in the kernel's process, see [AGT-147](#agt-147)).
*Source: ADR 0421 rule 1.*

<a id="agt-142"></a>**AGT-142** — Every write names whom it was made for, as the last line of a note and
as a log note posted with a created opportunity (part of the same draft and preview; when it fails the
answer says so and names the created record): `callerUserRef.displayName` on one line, cut at 120
characters (an empty or whitespace-only name counts as no name), else a fixed channel phrase ("eine Person im Web-Chat von idaria", "eine Person in
Microsoft Teams", "eine Person über idaria"); never a principal or raw id, in Odoo, preview or answer;
no name lookup.
*Source: ADR 0421 rule 1; ADR 0429 rule 1.*

<a id="agt-143"></a>**AGT-143** — `odoo_crm_propose_opportunity` and `odoo_crm_propose_note` write
nothing to Odoo: they validate, look for duplicates (W1: open opportunities of the same partner or a
similar name, at most 5), store a draft and return its preview. The draft key is `agentSlug`,
`channelType`, `conversationId` and `callerPrincipalId` of the call context, none from tool input; no
agent or caller means no draft; a turn without conversation id is keyed by agent, channel type and
person. One open draft per key (a new proposal replaces it, and the preview says so); a draft lives
15 minutes, is used once, and is kept only in the plugin's process or own store; a lost draft counts
as expired. The plugin composes the preview from the stored draft (database, operation, every field
value, partner id and name, fixed parts, note text verbatim, the "recorded for" line, duplicates,
deadline); the agent passes it on unchanged and says nothing is written yet.
*Source: ADR 0421 rule 2.*

<a id="agt-144"></a>**AGT-144** — `odoo_crm_confirm` and `odoo_crm_discard` take no argument that selects
or changes a draft; draft ids never pass a model. Confirm executes only the open draft of the same
key. Confirm in the proposing turn or a turn without turn id is refused; in an unattended turn
propose and confirm are refused, and the tools declare no `deterministic_action`. Turn id and
unattended mark come from the kernel's `turnContext` service, fail closed (missing service or member,
wrong type, throwing reader, or a running tool call different from the handed context refuse). The
draft leaves the store before the request is sent; a failed or unknown outcome does not reopen it,
and the answer says what is known and points to Odoo; after a write the answer states operation,
Odoo id and link, and fields from the executed draft. An expired, used or missing draft is a refusal
with its reason. A plain-text yes confirms in every channel: the model reads the yes, the plugin
decides which draft it releases.
*Source: ADR 0421 rule 3.*

<a id="agt-145"></a>**AGT-145** — In a team the draft binds to the person who asked the lead; the lead
holds no CRM tool and cannot confirm; the person confirms through the lead or by addressing the
member in the same conversation (the kernel's conversation id; each Teams channel thread is its own).
A pair whose member can write gets a consultation grant with `max_calls_per_turn = 1`, which replaces
the team default of 2 and counts every `consult` of the lead in that turn. A consulted turn on a
channel without a channel user carries no caller principal unless the pair's grant gives `discreet`
memory; without it propose and confirm are refused there, so writing through a lead in the web chat
needs that grant.
*Source: ADR 0421 rule 4; ADR 0431.*

<a id="agt-146"></a>**AGT-146** — `odoo_crm_writes_enabled` defaults to off; while off the write tools are
not offered, and it is read again when a draft is executed. The tool that ends in a write declares
`writeCapabilities` and `side_effects: write`, so reach, broad-reach confirmation and ADR 0005 see
it; the tools run only for an agent holding the grant. A created opportunity has no salesperson and
its Odoo author is the technical user.
*Source: ADR 0421 rules 4–5.*

<a id="agt-147"></a>**AGT-147** — Accepted by the owner: the model relays the preview and may misstate
it (the executed change is the stored draft, stated after the write); the model reads the yes and may
take a qualified answer as consent; the key binds a confirm to a turn of the asking person, not to
the author of the words taken as consent, until the kernel states a turn's inbound message; where a
pair is not limited to one call per turn, a careless or prompt-injected lead can make its member
propose and confirm within one turn; in a web chat without conversation id a yes in one chat releases
the draft shown in another chat with the same agent; the plugin enforces all of this, not the kernel: plugins
run in the kernel's process, and the plugin offering the tools (`odoo.agentToolkit.crm@1`) hands the call
context on and could hand on another (and so another draft key).
*Source: ADR 0421.*
