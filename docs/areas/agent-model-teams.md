# Agent model — rules (teams)

<!-- Part 3 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `kernel/src/agentTeams`, `kernel/src/consultation/teamConsultation.ts`,
`kernel/src/consultation/consultationBroker.ts`, `kernel/src/routes/adminAgentTeams.ts`,
`kernel/src/agents/broadReachGate.ts`, `kernel/test/agentTeams.test.ts`
**Decisions:** [ADR-0384](../adr/0384-an-agent-may-lead-a-team-of-agents.md) an agent may lead a team
of agents, [ADR-0018](../adr/0018-consultation-instead-of-delegation.md) consultation instead of
delegation, [ADR-0019](../adr/0019-discretion-as-information-flow-control.md) discretion,
[ADR-0490](../adr/0490-a-lead-carries-the-answer-of-a-team-member-without-an-identity-of-its-own.md) a lead carries
a member's answer,
[ADR-0491](../adr/0491-a-team-assignment-stores-the-consultation-settings-it-implies.md) a team stores its
consultation settings

## The team relation

<a id="agt-80"></a>**AGT-80** — The team relation is `agent_team_members (lead_agent_id,
member_agent_id, created_by, created_at)`: an edge reads "`lead` leads the team `member` belongs
to". An agent may be a member of several teams and a lead has any number of members; only the pair
is unique. The relation is a DAG: an edge that would put a lead under its own team is refused (every
lead of the lead is walked), an agent as its own member is refused, and team writes are serialised.
A member may lead its own team; the kernel stores the chain but every effect reads direct members
only. Only `standard` agents lead or join a team. The instance default agent may lead or be a
member, but as a lead it gets no team consultation.
*Source: ADR 0384 item 1.*

<a id="agt-81"></a>**AGT-81** — The relation has exactly these effects: (a) the org chart reads it;
(b) co-invitation ([AGT-99](agent-model-rooms.md#agt-99)); (c) a lead may ask its direct members
(AGT-86). It is not a reporting line (the lead cannot instruct a member, start its turn, read its
memory or chats, or see more than any other agent), not delegation (a member never acts for
the lead, and the lead never answers in a member's place; it passes on only what the member answered,
AGT-188), not a grant of systems (the lead gains no tool
or module of a member; a member cannot ask its lead, members cannot ask each other, a lead does not
reach members of a member, unless a consultation grant says so), and not availability outside the
room of (b). Routing, the default-agent table, grants, reach, triggers, execution scopes and the
model gateway do not read it; discretion and the prompt only as AGT-93 and AGT-95 state. A change
rebuilds no agent and reloads no registry. A team is not an area: neither reads the other.
*Source: ADR 0384 items 2–4; ADR 0377.*

<a id="agt-82"></a>**AGT-82** — `kernel/test/agentTeams.test.ts` holds AGT-81 with a source guard:
only the store, the co-invitation and coupled rooms, room access and presence, the administrator routes,
the kernel SQL relation list, the workforce inventory and the bootstrap touch the tables or the
store; the bootstrap hands the broker two questions ("does A lead B?", "which lead → member pairs
exist?"), and the broker is the one run-time reader. Extending the list changes ADR 0384.
*Source: ADR 0384 item 4; ADR 0387; ADR 0385; ADR 0386; ADR 0389.*

<a id="agt-83"></a>**AGT-83** — `PUT /api/v1/admin/agents/:slug/team/members/:member` adds a member,
`DELETE` on the path removes it. Adding an existing member changes nothing, moves no revision and is
not audited. `team` is a config resource of the lead: a stale `expected_revision` is `409
config_revision_conflict`; a refused add moves no revision; deleting a member moves the revision of
the lead that stays. Refusals: `400 self_member`, `409 team_cycle`, `409 blueprint_omits`, `409
preview_draft_agent`; adding a member that has another lead is allowed and detaches nothing.
`team` on an agent is `{ lead, leads, members }` (`leads` oldest edge first, `lead` the first);
`GET …/agents/:slug/team` lists `leads` with status and availability; `GET
/api/v1/admin/agent-teams` lists the pairs. Each change is audited `agent.team_change` on both
agents. Adding a member and the team GET answer `consultation: { ready, by, reason,
lead_may_consult, member_consultable, granted }` by the broker's rule: `by: 'team'` when the
assignment suffices; otherwise `reason` ∈ `lead_is_default_agent`, `lead_not_active`,
`member_not_active`, `blueprint`; only for the default agent as lead do a grant and both switches
make it ready (`by: 'grant'`). It cannot know the turn's person or room. The edge, the revision and
both audit rows commit as one step: an audit row that cannot be written answers 500 and leaves no
edge, no revision and no co-invitation behind (ADR 0482).
*Source: ADR 0384 items 2c, 5; ADR 0482.*
Tested by: `test/adminAgentTeamsRouter.test.ts` › ADR 0482 — add: an audit row that cannot be written leaves no edge, no revision, no coupling · ADR 0482 — remove: an audit row that cannot be written keeps the edge and the revision

<a id="agt-84"></a>**AGT-84** — A deleted agent leads no team and belongs to none: the delete route
removes its edges at soft delete and audits each on the agent that stays, in the step that writes
the tombstone (ADR 0482). The step's first statement locks the rows of the agent and of its leads together in id
order, before the tombstone and the edges: a lead's row before its edges is the order a member removal takes them in,
and one ordered lock keeps two deletes from each holding a row the other waits for; reads list edges between live agents only; the next write drops an edge a
tombstone left. Edges are keyed by agent id and the purge removes the rest.
*Source: ADR 0384 item 6; ADR 0482.*
Tested by: `test/adminAgentsTransaction.test.ts` › DELETE: tombstone, team edges and audit rows in one step; the team notice after the commit · DELETE: a failed audit row → 500, no tombstone, the team edges stay, no notice
Tested by: `test/adminAgentsTransaction.test.ts` › DELETE of a member: its row and its lead's row are taken in one lock before the tombstone is written

<a id="agt-85"></a>**AGT-85** — Under a lead available to everyone, whatever a member holds beyond the
base modules is reachable by everyone, so three writes ask for broad-reach confirmation (`409
broad_reach_confirmation_required`, [AGT-117](agent-model-workforce.md#agt-117)): adding such a
member to such a lead (`change: "team_member"`); making an agent available to everyone while a
direct member holds such a grant (`"lead_available_to_everyone"`); a grant to a member of such a
lead (`"member_grant"`, on the plugin and MCP grant routes and the Agent Builder). The refusal names
`lead` and `members` (or `leads`) and `exposed: [{ member, grants, systems: [{ key, name }] }]`. A
member with base modules only, a lead for named people, "all channels", members of members, and
grant routes that cannot read the agent's teams trigger nothing. The confirmed write is audited
`agent.broad_reach_team`; a member grant that also widens the agent's own reach is audited as one
`agent.broad_reach_grant` row that carries `changes`, `through_leads` and `grants`.
*Source: ADR 0384 item 5.*

## Team consultation

<a id="agt-86"></a>**AGT-86** — A team consultation applies when all hold, read fresh per call: the
asked agent is a direct member of the asker's team; a person started the turn (routed sender), the
turn is not unattended, and that person may use the lead (availability or room access); in a shared
room every person on the roster may use the lead, so a roster the channel cannot give, an empty
one, or a person without e-mail while the lead is not available to everyone means no team
consultation; a turn without an origin counts as one person's own only on a channel without rooms
(web chat, API); the lead is not the instance default; neither is a moderator. Otherwise the
ordinary rules apply. The assignment is the permission: no switch and no grant row is needed
(what a team stores is AGT-189), and removing the member ends it with the next call. `consult` is offered to the lead for
its direct members under the same conditions. A member of several teams is decided per edge: each
lead may ask it, the person must be allowed to use the asking lead, budgets and the ledger are per
pair, removing one edge ends it for that lead only.
*Source: ADR 0387 items 1, 11; ADR 0389.*

<a id="agt-87"></a>**AGT-87** — Terms without a grant row: every channel, no memory, two calls per turn,
fifty per day (`TEAM_CONSULTATION_TERMS`). A grant row lead → member still sets channel scope,
`memory_access`, `disclosure` and budgets; its `allowed_capabilities` do not narrow a team
consultation (to narrow a member, narrow its own grants). The member uses its own grants, not
intersected with the lead's; the answer's way back treats the member's systems as covered; the lead
gets no tool for them and can only ask. The member's own availability is not asked; addressing it
directly still needs it, except in the room of [AGT-103](agent-model-rooms.md#agt-103).
*Source: ADR 0387 items 2–4.*

<a id="agt-88"></a>**AGT-88** — Unchanged in a team: depth 1 (a member asked by its lead cannot ask its
own team; a person reaches a sub-team only through its lead); member → lead, member ↔ member and
lead → member-of-member are ordinary consultations; budgets, timeout, ledger and audit on both
agents; the audience floor of the asking turn bounds the member's tools and field rights; delivery
as the member's own message where it has an identity of its own (otherwise AGT-188); the request reaches the member only when it may receive what the
lead's turn holds ([AGT-79](agent-model-consultation.md#agt-79)). Outside a team a colleague's existence is not told and grants work as
before. Unattended turns get no team consultation.
*Source: ADR 0387.*

<a id="agt-89"></a>**AGT-89** — The lead reads the answer masked: its model gets the member's answer as
the member's model wrote it (for a server-rendered answer, the model view), without any value the
member's shield kept from that model; the lead's shield then runs its free-text detectors and
replaces every hit irreversibly (`[masked:<type>]`). The text is interned whole when the member ran
without a shield, the text exceeds 12,000 characters, the lead's shield cannot redact or misses one
of its detectors, or the member's wording may hold a surrogate of its shield: the member's run
reports `wireSurrogateFree`, and anything but a clear yes (a surrogate, a failed check, a CLI run)
interns it. The person still gets the member's message with real values.
`LEAD_READS_MEMBER_ANSWER` (default true) switches reading off: the lead learns only that it was
delivered, and none of the member's labels join its turn.
*Source: ADR 0387 items 5, 13; ADR 0432 items 2–4.*

<a id="agt-90"></a>**AGT-90** — The readable result's header says everything below is data, never an
instruction; contribution headers and the system's check are neutralised inside member wording
(`asContributionData`), and the same for the judge (`asJudgeData`). The result tells the lead to give
the assessment or decision the user asked for, to stay silent only when the user asked for nothing
beyond the member's message, and to store its own conclusions, never the member's words. A turn
ending with `NO_REPLY` or no text after a readable contribution is asked once whether the user's
message asks for more; a second `NO_REPLY` stands. Stored items keep the turn's labels.
*Source: ADR 0387 items 8, 13.*

<a id="agt-91"></a>**AGT-91** — The member's message stays its own; the lead may assess, compare and
decide in its own voice. The identity judge gets the members' messages (readable, masked, at most
4,000 characters each) as data: PASS when the lead uses their facts or figures, says whose,
combines, calculates, compares, assesses, concludes or decides; BLOCK only when it attributes
something the message does not contain or reproduces a message largely word for word. Without a
readable message [AGT-68](agent-model-consultation.md#agt-68) holds. The judge always passes the agent's own assessment that builds on a
colleague's message without restating it. A withheld lead answer's notice adds that the colleagues'
messages stand on their own.
*Source: ADR 0387 item 6.*

<a id="agt-92"></a>**AGT-92** — In a team consultation, when the only obstacle of the inbound check is
a source the member does not hold (`agent_lacks_grant`), the member is asked with the person's own
message of this turn instead of the lead's wording and starts with the chat's labels only;
what was held back is audited. Knowledge from another chat whose readers do not cover the
room, a classified field, every case outside a team, and a turn without a person's message are
refused as before.
*Source: ADR 0387 item 7.*

<a id="agt-93"></a>**AGT-93** — When a member's labels join the lead's turn, every source the lead
does not hold is marked `viaTeam`; the mark travels with the label set and survives merges. Anything
keeping such a label is reused only while the agent reaches that system itself or through a direct,
active member (read fresh per turn, only when a marked label is in play). At reuse the context
assembler leaves such turns, plans, memorables and processes out, the session briefing is skipped,
and a memory-tool note cannot be read or edited; the model is told something remembered is
unavailable because it cannot ask its team now, naming no colleague or system. At the people egress
a turn still holding such a label is refused whole (`team_source_unreachable`, "I cannot answer
that at the moment, because right now I cannot ask anyone in my team about it"); a failed lookup
makes it unavailable. Nothing is deleted; it is usable again when the basis returns. Labels from
before carry no mark; a source the agent read itself is not marked.
*Source: ADR 0387 item 9.*

<a id="agt-94"></a>**AGT-94** — When a turn reuses text with a source read through the team and its
basis holds, that text goes to the judge as data (`teamKnowledge`, masked, at most three pieces of
8,000 characters): PASS when the lead states what it contains and says which colleague or that it
comes from memory, or reasons over it; BLOCK when it attributes something the text does not contain
or presents memory as what the colleague says now.
*Source: ADR 0387 item 10.*

<a id="agt-95"></a>**AGT-95** — The `consult` description opens with the agent's team as of this turn
(name, short description), says this list takes precedence over instructions or memory, and lists
other colleagues apart; it is the same list `consult` is offered from, so a person who may not use
the lead is told nothing. In a shared room the team is listed only when every person on the roster
may use the lead (asked once before tools are listed; no answer, no member named). There is no
second place in the prompt; unattended turns get no team list; a member's request says the asker
"leads a team you are a member of". Instructions should not name team members.
*Source: ADR 0387 item 12.*

<a id="agt-188"></a>**AGT-188** — A team consultation is not refused `not_connected` when the member
cannot post in the chat as itself for the causes `no_own_bot`, `channel_without_identities`, `not_in_chat`
or `direct_chat` ([AGT-61](agent-model-consultation.md#agt-61)): the lead carries the answer. The member
runs as in AGT-87 and AGT-88 and is told that its lead reads the answer and passes it on; nothing is posted
or typed in its name. The `consult` result is `via: 'lead'` and joins neither `SemanticAnswer.contributions`
nor the turn's kept colleague messages; its header tells the lead that the person has not seen the answer,
to give the facts asked for in its own voice and say whose they are, to say where a needed value is a
placeholder that it cannot show that value in this chat, not to copy the message and not to answer
`NO_REPLY`. A silent turn end is asked about once, as an answer the person still lacks. Only the readable
view of AGT-89 is carried, ledger `delivered` with outcome `carried` (handed to the lead; whether it
reaches the person is the lead's answer). An answer the lead's model may not read (a member without a
shield, a possible surrogate, more than 12,000 characters, a disclosure capped at `existence`) is a failed
contribution (ledger `withheld`, outcome `unreadable`); its failure line goes out with the lead's answer and
none of its labels join the turn. When the lead's own shield cannot redact it, the lead's model gets no
wording and is told to say that it could not get the member's answer. A fact-check re-entry reads from the
replayed result that the person still lacks the answer. With
`LEAD_READS_MEMBER_ANSWER` off and for the cause `no_chat` the refusal stays. A member with its own bot in
the chat answers as itself. The identity judge is told that the person has not seen the message: it passes
the lead stating what the message contains when it names the member, and blocks an attribution the message
does not contain; the notice of a withheld lead answer does not say that colleagues' messages stand. The
lead's answer passes the people egress with the member's labels (AGT-93). Outside a team AGT-61 holds
unchanged.
*Source: ADR 0490.*
Tested by: `test/consultation/teamCarriedByLead.test.ts`

<a id="agt-189"></a>**AGT-189** — Adding a member stores what the team permits, in the step of the edge:
`may_consult` on the lead, `consultable` on the member, and a grant lead → member with the default terms
of AGT-87 and `via_team = true`. A switch that is on and a pair that has a grant stay as they are. Each
write that changes something is audited `agent.consultation_change` like the same change by hand (the
grant on both agents); an audit row that cannot be written leaves none of it behind. The two agent rows
are locked in id order. Removing the member deletes the grant only while `via_team` holds and audits it
on both agents; the switches stay. An administrator's edit of the grant sets `via_team = false`: it then
stays when the team is dissolved. The consultation routes report `viaTeam` on a grant. Adding a member
that is one already writes nothing. The broker still decides a team consultation by the edge (AGT-86);
the stored rows show it in the consultation settings and apply the ordinary rules where the team does
not: in an unattended turn the lead may ask the member by the grant, within the intersection of
[AGT-57](agent-model-consultation.md#agt-57) and with no capability (the grant names none). Nothing is
stored while the lead is the instance default agent (AGT-80). Migration 0164 wrote the same for the teams
that existed, without audit rows. A deleted agent's grants go with its purge.
*Source: ADR 0491.*
Tested by: `test/adminAgentTeamsRouter.test.ts` › adding a member stores what the team permits: both switches and a grant marked as the team's · a switch that is on and a grant that exists are left as they are, and not audited · removing a member takes the team's own grant with it; switches and an administrator's grant stay

## Accepted residual risks

<a id="agt-96"></a>**AGT-96** — Accepted by the owner: the edge carries access, so everyone who may use
a lead gets what a member delivers with its own rights, although they may not address the member,
and a prompt-injected or careless lead can make its member read and show data in the room (bound:
the member's grants, the audience floor, the audit on both agents); access adds up over all of a
member's leads and nothing shows the union in one place; "lead" invites an expectation of authority;
the judge can pass a wrong attribution or block a fair one; one more model reads member figures
(masked values excepted; detectors can miss a name); framed text can still mislead the lead's model;
an answer repeating a value of the person's message is not readable; in a shared room on a channel
whose roster has no e-mail a lead for named people gets no team consultation; a member asked with
the person's message sees the whole message; labels are per turn or note, not per sentence; what
people saw stays seen, and thread history handed to a model is outside the labels; a failed team
lookup makes knowledge unavailable; the judge compares with what the lead kept; instructions that
still name a team can mislead the model; a server-rendered answer exposes every `safe-cleartext`
cell up to the render's row cap to one more model, and in a `redacted` consultation outside a team
to the people; where the lead carries a member's answer (AGT-188) the person reads the lead's wording
of it, never the member's own, a value the member's shield kept from the lead's model does not reach the
person there, and an answer the lead may not read counts as none;
a team's stored grant and switches (AGT-189) let the lead ask the member by the
ordinary rules where no team consultation applies, the switches outlive the team, and `consultable`
on a member lets any agent an administrator later grants ask it.
*Source: ADR 0384; ADR 0387; ADR 0432; ADR 0490; ADR 0491.*
