# Agent model — rules (rooms: co-invitation and room access)

<!-- Part 4 of the agent-model spec; see agent-model.md for the list of parts. -->

**Code:** `kernel/src/agentTeams` (`teamCoInvite.ts`, `coupledRooms.ts`, `roomAccess.ts`,
`roomAccessIndex.ts`, `adminInstallIntents.ts`), `…/harness-agent-runtime/src/routing/managementRouter.ts`,
`kernel/src/routes/adminAgentRoomAccess.ts`, `kernel/src/routes/bindingRoomAccess.ts`
**Decisions:** [ADR-0389](../adr/0389-inviting-an-agent-into-a-room-lets-the-people-in-that-room-use-it-there.md)
inviting an agent into a room lets the people there use it,
[ADR-0384](../adr/0384-an-agent-may-lead-a-team-of-agents.md) teams of agents

## Who invited whom

<a id="agt-97"></a>**AGT-97** — Only a `bot_added` event that names the bot (`botChannelKey`) counts.
The kernel resolves the agent owning the key; without a key, for the channel's default bot or for a
deleted agent's bot nothing happens. A person's own chat (`chatType: 'direct'`),
`bot_present` and member changes invite nobody.
*Source: ADR 0386 item 1; ADR 0389 item 1.*

<a id="agt-98"></a>**AGT-98** — The inviter is the person who added the bot: `user:<e-mail>` when the
channel states a verified e-mail; a Teams inviter named only by Entra object id is looked up in the
Entra directory (an active, enabled person), never through a plugin; otherwise the channel's own id
(for example `user:teams-aad:<oid>`) stays and fails closed. When `POST
/api/v1/admin/agents/:slug/teams` makes the kernel install the agent's app, the route notes the
signed-in administrator for that agent and target in memory for ten minutes, used once, void when the
install does not start or is undone; while the kernel's install into that room runs or is recorded,
the administrator is the inviter whatever person the channel names, and is checked like any person. A
note lost to a restart leaves the inviter unknown.
*Source: ADR 0386 item 2; ADR 0389 item 2.*

## Co-invitation of a lead's team

<a id="agt-99"></a>**AGT-99** — When a lead's own bot is added, its direct members are asked for, in
the order they were added, only when the inviter may use the lead in that channel type by the
routing rule (if the channel names no inviter, only a lead available to everyone brings its team);
otherwise each member is `not_available` with the reason in `detail` and the channel is not asked.
The member's own availability is not asked; a disabled member does not come. A member needs its own
bot on that channel type (else `no_own_bot`), and the channel type a registered
`ChatCoInviteProvider` (else `unsupported`). The provider call is bounded to 30 s; a throw
or timeout is `failed`; an `inviteUrl` is kept only if `https:`; the plugin's `detail` is clipped.
*Source: ADR 0386 items 2–3.*

<a id="agt-100"></a>**AGT-100** — One level only: a member that came along brings no team. A member's
`bot_added` counts as the kernel's doing while the invite call runs, until its outcome is stored,
and for ten minutes after an `invited` or `failed` outcome; any other `bot_added` of that member is
a person inviting it, and its own members are asked for.
*Source: ADR 0386 item 4.*

<a id="agt-101"></a>**AGT-101** — `chat_team_invites` holds one row per (channel type,
chat, lead, member) with `status`, `detail`, `invite_url`, `invited_by` (the person who
added the lead); no message content, no secret. `GET
/api/v1/admin/agents/:slug/team/invitations` lists what a lead caused, newest first. Every
`bot_added` of the lead asks again for every member: a present bot answers `already_present` (and
keeps `brought_by_kernel` if the kernel brought it); an unchanged repeat is not audited; a waiting
member (`needs_human`, `failed`) whose bot arrives becomes `invited` while its lead is in the room;
rows the kernel refused itself stay. Each event gets one audit entry `agent.team_invite` (actor
`system:team-invite`, target `agent:<lead>`, channel type, chat, inviter, outcome per
member).
*Source: ADR 0386 items 5–6.*

<a id="agt-102"></a>**AGT-102** — No substitute: where a member's bot is not in the chat, the
member is not there and never speaks through the lead's bot. Attributed delivery through the
asker's bot is not built.
*Source: ADR 0386 item 7.*

<a id="agt-103"></a>**AGT-103** — The coupled room is where the lead was added and the member came
along (a record `invited` or `already_present`), identified by the `scopeId` the channel states,
else the chat. There a person may address the member directly (own bot, explicit address,
stored selection) when they may use one of its leads there, by the lead's availability or by room
access to the lead. A binding or default entry never takes this path; everywhere else the member's
own availability decides. The router knows no team: it asks one installed question
(`setTeamRoomAccess`) and checks each returned lead as a routing target (live, enabled, channel,
sender). Fail closed: question not installed, no room stated, no settled record, edge gone, lead
disabled or deleted, records unreadable → the ordinary `agent_not_available` notice naming the
member, without the reason. The exception ends when the member leaves the team, either agent is
deleted or disabled, or either bot leaves; records are reloaded after each change and every 30 s;
the person's principal is the routed turn's own. Being co-invited gives no binding, selection or
grant and no right outside the room.
*Source: ADR 0386 items 8, 10; ADR 0389.*

<a id="agt-104"></a>**AGT-104** — The lead leaves (`removedBotChannelKeys`): every record it led there
becomes `ended`, waiting ones included. The kernel takes out only member bots its own request
brought (`brought_by_kernel`) via the optional provider `remove`; a bot that was there before or a
person added stays. A `retryable` removal is asked again after 1 and 5 minutes unless the lead came
back, then marked (`removal_pending_since`) and swept every 5 minutes, also after a restart, for up
to a day; the mark goes when the bot is out, the channel answers finally, another lead holds the
member, or the member is brought in again; administrators see `removal_pending`. `brought_by_kernel` is
cleared when the bot is out or another lead's coupling takes the duty; a bot a person removed and
re-added belongs to that person; removal does not need the lead; while the member's own bot is
unknown, the channel is not asked.
*Source: ADR 0386 item 9.*

<a id="agt-105"></a>**AGT-105** — A member leaving ends its own records only. With several leads a
member comes with whichever lead is added, stays while another lead holds it, and its kernel-brought
bot is taken out only when no coupling remains. When a lead comes back, its team is asked for again.
When an agent joins a team whose lead is in rooms, `memberJoinedTeam` brings it into every room the
lead's own bot was added to (`chat_agent_presence`: the row ends when the bot leaves the room,
reported or removed by the kernel, or the agent is deleted, and reopens when the bot is added again; a bot
that merely came along with its lead gets no row (one level), nor does a person's own chat; for a room coupled
before migration 0133, the lead's co-invitation records, minus those ended because the lead left or was
deleted, and only where a member was in fact in the room once (`invited`, `already_present` or `ended`): a
row that merely failed, such as a person's own chat, is no room), under AGT-99, once
per lead and room, audited `agent.team_invite` with `reason: "joined the team"`; the inviter is the
recorded `invited_by` while that person may still use the lead, never the administrator who edited the
team. The presence row grants nothing; its readers are this catch-up and room access.
*Source: ADR 0386 item 9.*

<a id="agt-106"></a>**AGT-106** — Ends the platform does not report are settled like a reported leave:
`DELETE /api/v1/admin/agents/:slug/teams/:teamId` (also taking out the lead's kernel-brought
members), removing a member from the team (in every room), and deleting an agent (before the
delete). Disabling an agent ends nothing and removes no bot; the router suspends the exception while
the lead is disabled. Rows stay as history and go with the purge.
*Source: ADR 0386 item 9.*

## Room access

<a id="agt-107"></a>**AGT-107** — Inviting an agent's own bot into a room (not a direct chat, not
`bot_present`, not the default bot, not a member the kernel brought along) gives room access when
the inviter may use the agent by its own availability in that channel type; no administrator role
is needed or enough; room access is never read for this question (access cannot be handed on). An
unknown inviter gives nothing. Covered are the people on the room's roster at that moment, read
through the agent's own bot without cache, as `user:<e-mail>` (e-mail or UPN); a person without one
is counted, not covered; bots are not people. Only a complete roster counts: `partial`, `unknown`,
no provider, a throw or no answer within 15 s covers nobody, and the record says why. There is no
room-size limit and no broad-reach confirmation.
*Source: ADR 0389 items 1–4.*

<a id="agt-108"></a>**AGT-108** — Later arrivals are covered only by a `members_added` event naming an
adder (`addedBy`) who may use the agent by its own availability; otherwise the newcomer is listed as
not covered, and while that person is in the room the lead does not ask its team there. Repair: an
entitled person re-adds the agent, or the administrator refreshes.
*Source: ADR 0389 item 5.*

<a id="agt-109"></a>**AGT-109** — In that room (the stated `scopeId`, else the chat; in Teams a
team with all channels) a covered person counts as a person who may use the agent for: routing by
self-addressing matches (own bot, explicit address, stored selection) and that room's binding,
never a default entry; `consult` and the team conditions; addressing a member that came with the
lead. The agent's own conditions stay (enabled, not deleted, channel type); outside the room nothing
changes. Access counts only while the giver may still use the agent by its own availability, read
every turn; administrator-given access rests on nobody. It ends for everyone when the agent's bot leaves
(reported, removed by the kernel, agent deleted); for a person who left, after every membership
event the roster is re-read and whoever is off a complete roster loses it (no complete roster:
nothing ends or is added). Disabling the agent ends nothing.
*Source: ADR 0389 items 6–8.*

<a id="agt-110"></a>**AGT-110** — `chat_room_access` holds one row per room, agent and person
with giver, how (`invited`, `joined`, `bound`, `admin`) and end time. The presence row records the
last invitation's outcome (`granted`, `inviter_unknown`, `inviter_not_available`,
`roster_unavailable`) and counts. Routing reads access through one in-memory index reloaded after
every kernel change and every 30 s, emptied when the read fails. Every change is audited
`agent.room_access` (actor `system:room-access` or the administrator) with channel type, room, giver and
principals, never message content. `GET /api/v1/admin/agents/:slug/room-access` lists rooms,
outcome, giver, covered and not covered; `DELETE` on a room takes access back for everyone there
(invitation and binding rows) until the next invitation; `POST …/refresh` reads the roster now and
covers it with the administrator as giver. Covering a complete roster replaces the one the same source (invitation or
binding) gave the agent in that chat: the upsert, the read of the open rows and the end of the stale ones run in one
transaction under a transaction-scoped advisory lock on (channel type, chat, agent, source), so of two replacements at
the same time the second waits and one roster stays open; the roster itself is read before the transaction.
*Source: ADR 0389 items 9–10.*
Tested by: `test/roomAccess.test.ts` › an administrator's refresh holds the roster before it writes and before it reads the open rows · an invitation and a binding hold the roster of their own source
Tested by: `test/roomAccessStep.pg.test.ts` › two refreshes of one room at the same time leave the roster of one of them

<a id="agt-111"></a>**AGT-111** — Room access changes nothing else: discretion by labels and readers,
masking, and knowledge from other chats stay; whether a team comes along is still the
inviter's own availability; nothing is written to grants, bindings, selections, default entries or
availability; no backfill.
*Source: ADR 0389 item 11.*

<a id="agt-112"></a>**AGT-112** — Binding a chat to an agent (`PUT
/api/v1/admin/channels/binding`, canvas line) is the same act: the giver is the signed-in
administrator, only when that administrator may use the agent (otherwise the binding is written and gives
nobody anything); covered is the chat's complete roster, read through the agent's own bot,
else the channel's default bot; later joiners per AGT-108; how = `bound`. The route answers
`roomAccess: { status, covered, notCovered, detail? }`. It ends when the binding is removed or names
another agent; invitation access in the room is independent. A binding still routes only to an
agent the sender may use; covered people count there. No backfill for existing bindings. The binding change itself
(delete, insert, its `channel.binding_change` audit row and the end of the access a removed binding gave) commits in
one transaction (ADR 0482) on every route that removes a binding: `PUT`/`DELETE /api/v1/admin/channels/binding`,
`PUT /api/v1/admin/agents/:slug/bindings` and the canvas line. A step that changes a channel key holds a
transaction-scoped advisory lock on the key (`ConfigStore.lockChannelKey`), so a second change of the same key waits;
audit row and room cleanup name the agent of the row the delete removed, and the agent's bindings route and the canvas
line remove a key only while it still names that agent (otherwise no audit row and no cleanup). The room-access index reload, the registry reload and the access a new binding
gives run after the commit; a failed write answers 500 with the previous binding and its access in place. The step
that covers a binding's roster first reads the binding `FOR KEY SHARE`: a binding that is gone or names another agent
by then covers nobody (`roster_unavailable`), and a removal waits for the step and ends its rows, so no `bound` row
outlives its binding and a later binding of the same agent that covers nobody lets nobody in.
*Source: ADR 0389 item 12; ADR 0034; ADR 0482.*
Tested by: `test/adminChannelsBindingRoomAccess.test.ts` › clear, DELETE and rebind: a room access that cannot be ended fails the request and keeps the binding · audit row and room cleanup name the agent of the removed row, not one read before the step · a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with roster_unavailable, the person stays out · a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with inviter_not_available, the person stays out
Tested by: `test/roomAccess.test.ts` › a binding that is gone or names another agent by the time its roster is covered gives nobody anything
Tested by: `test/agentBuilderTransaction.test.ts` › a line whose room is bound to another agent by now removes nothing there
Tested by: `test/roomAccessStep.pg.test.ts` › a binding that is gone gives nobody anything; a removal waits for a cover in flight and ends its rows · a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with roster_unavailable, the person stays out · a clear whose room-access audit row fails keeps binding and access; cleared again and rebound with inviter_not_available, the person stays out
Tested by: `test/channelBindingStep.pg.test.ts` › a second step on the same channel key waits for the first and removes the binding that one committed
Tested by: `test/agentBuilderTransaction.test.ts` › the access ends for the agent the removed row named, and its index reloads before the registry
Tested by: `test/adminAgentsTransaction.test.ts` › leaves a key that names another agent by the time of the delete, without an audit row

<a id="agt-185"></a>**AGT-185** — A write of an agent's settings compares against the row it replaces. Inside its
step the route takes the agent's row (`SELECT … FOR UPDATE`, or the revision claim) and then reads the agent on the
step's connection; the audit row's `before` and the "nothing changed" check that skips the audit row use that read,
never the row the route read before the step. This holds for `PATCH /api/v1/admin/agents/:slug` and for `PUT`
`context-memory`, `agent-to-agent`, `fast-lane`, `upload-ingest`, `auto-memory`, `area`, `model-policy` and
`PUT`/`DELETE peer-channels/…`; `PUT …/bindings` reads the agent's bindings after it took the row and uses that one
read for the channel-type check and the removals; room access is given for exactly the bindings the step inserted. `PUT …/identity` takes the row
before it compiles, so the prompt is compiled for the model policy that row holds. Checks that answer 4xx before
the step (blueprint limits, the shared-memory confirmation) still use the earlier read. End of service runs before
the step, outside Postgres; a disable whose step finds the row enabled although the request ended nothing writes
nothing, ends the service and runs the step again. Accepted: when the step then fails, what end of service ended
(processes, subscriptions, execution scopes, notices) stays ended while the agent stays enabled; the retry completes it.
*Source: ADR 0277; ADR 0482.*
Tested by: `test/adminAgentsTransaction.test.ts` › PUT fast-lane: a value a concurrent request changed in between is audited, not taken for unchanged · PATCH: name and status `before` come from the row the step replaces · clears a binding a concurrent request added after the route could have read the set · PATCH disable: an agent a concurrent request enabled after the route read it is taken out of service before it is disabled
Tested by: `test/adminAgentsIdentityRoutes.test.ts` › a model policy that committed after the route read the agent decides the compiled family
Tested by: `test/adminAgentsBindingRoomAccess.test.ts` › a binding the step read as kept but had to insert again is given
Tested by: `test/agentAdminTransaction.pg.test.ts` › a step that takes the agent's row reads what the step before it committed

## Accepted residual risks

<a id="agt-113"></a>**AGT-113** — Accepted by the owner: nothing happens until each channel plugin
states `botChannelKey` and registers a provider; a member's own availability no longer keeps it out
of a room its lead is invited to; the room exception is a second way to make an agent addressable;
a room lives up to 30 s longer on another instance; on Discord and Telegram "automatically" means
"told what to click"; a member added by hand within ten minutes of a failed attempt brings no team;
there is no administrator retry. Every person who may use an agent may give it to a room of any size,
with everything its team reaches, without broad-reach confirmation and without a per-agent switch;
guests and people of other organisations on the roster are covered; a later arrival added by
someone without the agent stops the lead's team consultation there until repaired; a channel
without a complete roster gives nobody anything.
*Source: ADR 0386; ADR 0389.*
