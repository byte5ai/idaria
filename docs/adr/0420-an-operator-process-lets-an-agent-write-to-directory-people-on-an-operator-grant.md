# 0420 — An operator process lets an agent write to directory people only on an operator grant

## Status

Proposed

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (gap L1: an agent cannot write to a colleague on its own initiative)
- **Supersedes:** none. Adds a second ground for a private message as an agent's own identity
  beside the one of [ADR-0134](0134-agents-own-bots-on-channels.md) and spec 2043
  (`ownIdentityDirectSend.ts`); adds a grant to the consent surface of
  [ADR-0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md).

## Context and Problem Statement

An operator process, such as a scheduled Conductor workflow that follows up on missing
receipts, has to write to people who never talked to the agent: "Anna, two card payments
still lack a receipt", and after a week to the person in charge of bookkeeping.

The kernel has two ways to send a private message, and neither covers this:

- `targetedSend` with `asAgentSlug` (`middleware/src/channels/ownIdentityDirectSend.ts`) sends
  as the agent's own bot, but only to a person of a conversation that agent moderates;
  everybody else is `not_permitted`. That rule is what keeps a facilitator from writing to
  strangers.
- `targetedSend` without an agent (`targetedDeliveryService.ts`) sends through the default bot
  and reaches only people the kernel holds a conversation reference for, which means people
  who wrote to the bot first.

On which ground may an agent open a private conversation with a person of the directory, who
decides whom it may write to and how often, and what does the caller learn when the message
does not arrive?

## Decision Drivers

- An unsolicited message from a bot to a colleague is the most visible thing the platform does.
  The people it reaches did not ask for it, so the bound has to be the operator's, set
  explicitly, and visible afterwards.
- A model should not choose recipients. Whoever is written to follows from data and rules
  ([ADR-0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md)).
- A declaration is a request, never a grant (ADR-0407). A plugin update must not widen whom
  the plugin can reach.
- The moderation rule of own-identity sends stays as strict as it is for facilitators.
- An agent speaks only through its own bot, and every message says that an AI wrote it
  ([ADR-0134](0134-agents-own-bots-on-channels.md),
  [ADR-0089](0089-ai-disclosure-in-the-outgoing-contract.md)).
- A run that repeats after a restart must not write twice, and a pilot must be possible: first
  nobody, then a few named people, then everybody.
- "Not delivered" has to be a fact an operator view can show per person: the Teams app is
  not installed, the person blocked the bot, the person left.

## Considered Options

- **A — A new kernel service `operatorDirectSend@1` behind an operator grant with a policy**
  (agents, recipients, daily limit, delivery window) on the consent surface of ADR-0407
- **B — Loosen the rule of `targetedSend` + `asAgentSlug`**: a plugin whose agent holds it may
  write to any directory person
- **C — A Conductor step kind "notify person"** authorised by the workflow being
  operator-authored ([ADR-0125](0125-conductor-action-steps-flat-ids-in-the-operator-trust-class.md))
- **D — A `kernel:directMessage` capability** in `permissions.kernel_capabilities` (ADR-0407 as
  it is)
- **E — Send through the default bot** to anyone in the directory

## Decision Outcome

Chosen option: **A**, because it is the only one in which the operator sets the bound per
plugin, the kernel applies it to every send, and the facilitator rule stays untouched.

### The service

The kernel publishes `operatorDirectSend@1` (`@idaria/plugin-api`, `operatorDirectSend.ts`):
`send(request)` and `policy()`. A request names the agent (`agentSlug`), the channel type, the
recipient as a directory person id (`personId`, from `directoryPeople@1`,
[ADR-0416](0416-plugins-resolve-directory-people-through-a-facade-and-templates-gain-value-slots.md)),
a text, an `idempotencyKey`, optionally `dryRun` and a `purpose`. The recipient is never a
channel user id, a mail address or a principal string: only a person the kernel's own
directory holds as active can be addressed.

The text is sent as plain text. The kernel hands the channel no markup and no mention, and a
channel renders none from it. A link in the text stays a link the client may make clickable;
that is part of the residual risk below.

The service is a facade in the sense of
[ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md), bound to the calling
plugin (`perCallerService`). The kernel's own code does not use it to get around the policy:
there is no caller without a grant.

### The grant

A plugin asks with `permissions.direct_messages` in `manifest.yaml`:
`{ channels: [<channel type>, …], reason: <text shown to the operator> }`. The operator answers
on the plugin's one consent surface
(`GET|PUT /api/v1/admin/runtime/installed/:id/grants`), with a policy:

| Field | Meaning | Default when granting |
|---|---|---|
| `channel_types` | which of the declared channels | none ticked |
| `agents` | the agents the plugin may send as | none |
| `recipients` | `list` (named directory people) or `directory` (every active person) | `list`, empty |
| `daily_limit_per_recipient` | delivered messages per recipient, agent and local day | 1 (at most 5) |
| `daily_limit_total` | delivered messages of the grant per local day, over all recipients and agents | required for `directory`, no default; optional for `list` |
| `rate_per_minute` | sends the grant hands to the channel per minute | 30 (at most 120) |
| `window` | IANA time zone, weekdays, `from`–`until` local time | Monday–Friday 09:00–17:00 in the instance's zone |

- **Ungranted by default.** Like a kernel capability, the grant starts unticked at install. A
  granted policy with an empty recipient list reaches nobody; that is the first stage of a
  rollout, and a dry run already works in it.
- **`directory` needs a total.** A grant for every active person cannot be saved without
  `daily_limit_total`: the operator states how many people one day may reach. The limit per
  recipient counts per agent, so a grant with several agents can reach one person several
  times a day; the total bounds that too.
- **Consent never exceeds the declaration.** A channel type the manifest does not declare is
  refused.
- **Update rule U1 of ADR-0407.** A version that newly declares `direct_messages`, or a channel
  type the installed version did not, needs the update confirmation (reason
  `adds_direct_messages`) and starts ungranted for what is new. A version that drops the
  declaration ends the grant at ingest; uninstall deletes it.
- **In effect from the next send.** The policy is read on every `send`. A read that fails
  answers `refused: unavailable`; it never falls back to "allowed".
- **Audit.** Every change of the policy writes the existing `plugin.grants_change` row with the
  policy before and after. Widening `recipients` from `list` to `directory` is such a change
  and is named in the row.

This is not an entry of `permissions.kernel_capabilities`. That list holds kernel tools a
plugin runs through `ctx.tools.invoke`; this is a service with a policy, and a yes/no row
could not carry it.

### The bound is the policy; the turn check is a brake

A call from inside a model turn is refused (`in_model_turn`). The kernel decides that from its
own turn register (`currentAgentTurn()` / `kernelTurnIdentity()`,
[ADR-0409](0409-a-turns-identity-is-the-kernels.md)), not from the plugin's scope or from
anything the caller states.

That check stops wrong wiring: a tool a model calls cannot write to a third person directly. It
is **not** the boundary, and this record does not claim that no model can ever influence a
recipient:

- Work a tool starts and that runs after the turn ended (a timer, a job, a row another run
  picks up) belongs to no turn ([ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md)).
- In a workflow the output of an agent step can flow through `{{…}}` into the input of a later
  action step.

What bounds both is the policy, above all the recipient list, the limits and the window. In
addition, plugin code follows a rule the boilerplate checklist names and review checks:
**neither the recipient nor the text of an operator direct send comes from the output of a
model or of an agent step.** Recipients come from the connected system's data and the
directory; text comes from templates the operator set and from that data.

### What the kernel checks on every send

In this order. The table names the class of outcome each check ends in; the first that fails
decides, and nothing is sent:

| # | Check | Outcome |
|---|---|---|
| 1 | The request is well-formed (lengths, `purpose` pattern) | `refused: invalid_request` |
| 2 | The call does not run inside a model turn | `refused: in_model_turn` |
| 3 | The policy can be read; the plugin holds a grant in effect for the channel type; the grant names the agent | `refused: unavailable`, `not_granted`, `agent_not_allowed` |
| 4 | The agent has an identity of its own on the channel and the channel plugin declares `supports.asChannelKey`. No other bot ever stands in | `refused: no_identity` |
| 5 | With `recipients: list`: the list contains `personId` | `refused: recipient_not_allowed` |
| 6 | The person exists and is active | `unreachable: person_not_found`, `person_inactive` |
| 7 | The `idempotencyKey` (below) | `delivered` with `replayed: true`, `refused: in_flight`, `refused: idempotency_conflict`, `unreachable: outcome_unknown` |
| 8 | Now is inside the delivery window | `deferred: outside_window` |
| 9 | Per-recipient limit, total limit, rate | `deferred: daily_limit`, `daily_limit_total`, `rate_limit` |

With a recipient list, check 5 comes before check 6 on purpose: a plugin learns whether a
person exists or is active only for people the operator put on its list. Everybody else is
`recipient_not_allowed`, whatever their state.

Then the kernel sends through the channel's targeted-send provider as the agent's identity,
with the person's channel user reference from the directory (Teams: the AAD object id), so a
first contact can open the 1:1. The message is marked as AI-generated exactly as every
own-identity send is (`markOwnIdentityMessage`: the channel's own label where the provider
declares `aiLabel`, otherwise the instance's disclosure line). What the provider reports comes
back unchanged: `user_not_found`, `app_not_installed`, `blocked`, `channel_error`.

A deferred send is not queued. The caller runs again (a schedule does) and asks again; the
kernel keeps no message text between runs.

### Reserve, count, send, record

Idempotency and the limits must hold for two requests at the same moment and across a crash,
so the kernel does not "check, then send":

1. **Reserve.** In one transaction the kernel takes a transaction-level advisory lock for
   (plugin, agent, person), a second one for the grant's totals, counts today's delivered and
   reserved sends, and inserts the row of this request with status `sending`. The row is
   unique on (plugin, hash of the idempotency key). Only transaction-level locks are used: the
   instance may sit behind a transaction pooler, where a session lock does not hold.
2. **Send.** After the commit the kernel hands the message to the channel.
3. **Record.** The row becomes `delivered` or `unreachable` with the provider's code.

From that follows what a second request with the same key gets:

- the row is `delivered`: that delivery, with `replayed: true`;
- the row is `sending` and young: `refused: in_flight`. A reserved row counts against the
  limits, so a parallel request cannot slip under them;
- the row is `sending` and old (the process died between step 2 and step 3):
  `unreachable: outcome_unknown`, now and for every later request with this key. **The kernel
  never sends a stranded reservation again by itself.** Whether the person got the message is
  not known, and one message too few is the smaller harm than the same reminder twice. An
  operator sees the row in the send log; the caller chooses a new key when it decides to write
  again;
- the row belongs to another recipient, agent or text: `refused: idempotency_conflict`. The
  row stores a hash over agent, person and text for this comparison, not the text;
- a row that ended `deferred`, `refused` or `unreachable` with another code does not hold the
  key: the same key may be used again.

A dry run (`dryRun: true`) makes checks 1–9, reserves nothing, sends nothing, counts nothing,
and answers `would_deliver` or the refusal or deferral a real send would get. What only the
channel knows (`app_not_installed`, `blocked`) a dry run cannot tell. A dry run is logged like
a send, so probing with dry runs is visible.

### Outcomes are a closed contract

`OperatorDirectSendOutcome` is `delivered` (with `messageId`, `conversationId`, `deliveredAt`,
`replayed`), `would_deliver`, `deferred`, `refused` or `unreachable`, each with a code from a
closed union (`OperatorDirectSendDeferralCode`, `…RefusalCode`, `…UnreachableCode`). `send`
never throws for one of them. The codes are what a workflow's run view and a plugin's register
show per person ("not reachable: app not installed"), so adding one is a change of the
contract, and a provider code the kernel does not know is reported as `channel_error`. The
`message` beside a code is the kernel's own sentence or the channel plugin's bounded one
([ADR-0406](0406-a-channel-plugin-reports-a-failure-as-a-code-and-a-fixed-sentence.md)), never
platform text.

`refused` means "nothing was sent"; of its codes only `in_flight` and `unavailable` describe
the moment and may differ on a later request. `deferred` carries `notBefore`. `unreachable`
means the person was not reached, or (`outcome_unknown`) that this is not known.

`delivered.messageId` is the id a reply of the person carries as `replyToMessageId`
([ADR-0030](0030-kernel-bounds-closing-scopes-and-the-deadline-wait.md), ADR-0415), which is
how an answer is bound to the reminder it answers.

### A send opens no other door

A delivered send creates nothing but its log row: no message subscription
(`conversationMessages@1`), no execution scope and no membership of a process. The
`conversationId` it reports is information. `conversationSend` in both versions keeps its own
conditions (a subscription of the agent, or a scope with the person as a target and member),
and a reply of the person does not make them a member of anything. Every further message to
the person is a `send` under the policy.

### The send log

Every decided request, dry runs included, is stored (`operator_direct_sends`): plugin, agent,
channel type, person id, instant, outcome and code, message id, whether it was a dry run, the
`purpose`, a hash of the idempotency key, and the hash over agent, person and text. **Not the
text.** When the call ran inside a Conductor action, the kernel adds the run and the step from
its own action context; a caller cannot state them, so a send cannot be attributed to a run it
did not come from. The log is the source of the counts, of the idempotency answer and of the
operator's view of who was written to (`OperatorDirectSendRecord`). Rows are kept 90 days. A
person's rows are part of the user purge
([ADR-0186](0186-user-purge-erases-one-person.md)).

### What stays as it is

- `targetedSend` with `asAgentSlug` keeps the moderation rule for every caller. A plugin with a
  `direct_messages` grant gains nothing there.
- `targetedSend` without an agent and Conductor human steps keep their own reach (people with a
  conversation reference, role holders).
- The answer of the person arrives as an ordinary turn of that agent's bot
  ([ADR-0028](0028-channel-triggered-workflows-start-only-for-the-addressed-agent.md) is not
  touched: no workflow is started by it).

### Consequences

- 🟢 **Good:** An operator process can remind and escalate in Teams as a named agent, and the
  operator decides once, per plugin, who can be reached, how often and when.
- 🟢 **Good:** A rollout has three stages without code: dry run, a list of pilot people, the
  directory.
- 🟢 **Good:** No plugin update can widen the reach, and whatever picks a recipient can only
  pick one the operator allowed, as often as the operator allowed.
- 🟢 **Good:** "Why did Anna get nothing" has a stored, typed answer.
- 🔴 **Bad:** A fourth grant on the consent surface, with a policy editor instead of a tick box.
- 🔴 **Bad:** Deferred messages need a caller that comes back. A one-shot job that is deferred
  never delivers.
- 🔴 **Bad (accepted residual risk):** inside the policy the plugin decides the text. A granted
  plugin can write misleading text, a link included, to every allowed person once per day. The
  disclosure mark, the limits, the log and the revoke are the answer; the kernel does not
  review text.
- 🔴 **Bad (accepted residual risk):** `in_model_turn` does not prove that no model influenced
  a send. Deferred work of a tool and a workflow that feeds an agent step's output into an
  action are outside a turn. The policy bounds what they can do; the plugin rule above is
  convention, kept by review.
- 🔴 **Bad:** After a crash in the middle of a send, that one message is reported
  `outcome_unknown` and not sent again; a person may miss one reminder.
- 🔴 **Bad:** On Teams a first contact still needs the agent's app installed for the person
  (`app_not_installed`). Distributing the app is an operations step outside the kernel.
- ⚪ **Neutral:** A limit per person over all plugins and agents is not part of this record; it
  can be added as an instance setting without changing the contract (`daily_limit` already
  covers its answer).
- ⚪ **Neutral:** One new table (`operator_direct_sends`) and one grant table or column set;
  the admin UI needs the policy editor and a list of sends. Without Postgres or without a
  directory the service answers `unavailable`.
- ⚪ **Neutral:** `@1` sends text only. Cards, mentions and files are a later version.

## Pros and Cons of the Options

### A — Service behind an operator grant with a policy

- 🟢 The bound is the operator's, per plugin, enforced in one place.
- 🟢 Typed outcomes and one log for every caller.
- 🔴 New service, new grant kind, new table.

### B — Loosen `asAgentSlug`

- 🟢 No new surface.
- 🔴 Every plugin an agent holds could write to the whole directory, facilitators included; the
  moderation rule would mean nothing. No limit, no window, no operator decision.

### C — A Conductor step kind

- 🟢 Visible as a node in the workflow.
- 🔴 A step has one fixed recipient; "each person with open items" is not a step. The work is
  done by a plugin action that iterates, and that action needs a service anyway.
- 🔴 "The workflow is operator-authored" says nothing about how many people a schedule may
  write to, and a builder draft would inherit the reach.

### D — A `kernel:directMessage` capability

- 🟢 Reuses ADR-0407 unchanged.
- 🔴 A capability grant is a tick: no recipients, no limit, no window. And the capability list
  is for kernel tools, which this is not.

### E — The default bot to anyone

- 🟢 No per-agent app to distribute.
- 🔴 The message would come from a bot that is not the agent whose task it is; the answer would
  reach another agent. Contradicts ADR-0134 ("no fallback identity").

## More Information

- [ADR-0134](0134-agents-own-bots-on-channels.md) (own bots, no fallback identity),
  [ADR-0089](0089-ai-disclosure-in-the-outgoing-contract.md) (disclosure),
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)
  (directory people), [ADR-0393](0393-a-plugin-runs-a-tool-only-inside-a-grant.md) and
  [ADR-0407](0407-a-plugin-runs-a-kernel-capability-without-an-agent-only-on-an-operator-grant.md)
  (grants), [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md) (facades),
  [ADR-0021](0021-deterministic-first-side-channels-and-uncluttered-answers.md).
- Contract: `middleware/packages/plugin-api/src/operatorDirectSend.ts` (plugin-api 1.122.0).
  The implementation (service, grant, table, admin UI) follows in its own change; until then no
  kernel publishes the service and a plugin that resolves it gets nothing.
- Existing code the implementation shares: `middleware/src/channels/ownIdentitySend.ts`
  (`markOwnIdentityMessage`, `unreachable`), `targetedSendRegistry.ts`,
  `middleware/src/routes/runtimeGrants.ts`, `middleware/src/plugins/grantGap.ts`,
  `middleware/src/plugins/archetypeUpdateConfirmation.ts`.
