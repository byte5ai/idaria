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
- A model must not choose recipients. Whoever is written to follows from data and rules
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
a plain text, an `idempotencyKey`, optionally `dryRun` and a `correlation` (run, step,
purpose). The recipient is never a channel user id, a mail address or a principal string: only
a person the kernel's own directory holds as active can be addressed.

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
| `window` | IANA time zone, weekdays, `from`–`until` local time | Monday–Friday 09:00–17:00 in the instance's zone |

- **Ungranted by default.** Like a kernel capability, the grant starts unticked at install. A
  granted policy with an empty recipient list reaches nobody; that is the first stage of a
  rollout, and a dry run already works in it.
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
plugin runs through `ctx.tools.invoke`; this is a service with a policy of four parts, and a
yes/no row could not carry it.

### What the kernel checks on every send

In this order; the first that fails decides the outcome, and nothing is sent:

1. The request is well-formed (`invalid_request`).
2. The call does not run inside a model turn (`in_model_turn`). A tool that a model calls
   cannot reach this service, whatever the plugin's grant: a prompt must not be able to make an
   agent write to a third person. Inside a turn an agent answers in the conversation it is in.
3. The plugin holds a grant in effect for the channel type (`not_granted`), the grant names the
   agent (`agent_not_allowed`), and the agent has an identity of its own on the channel and the
   channel plugin declares `supports.asChannelKey` (`no_identity`). No other bot ever stands in.
4. The person exists (`person_not_found`) and is active (`person_inactive`); the policy's
   recipients contain them (`recipient_not_allowed`).
5. The `idempotencyKey` was not used by this plugin before. If it was and that request was
   delivered, the answer is that delivery with `replayed: true`; with another recipient, agent
   or text it is `idempotency_conflict`.
6. Now is inside the delivery window (`deferred: outside_window`, with `notBefore`), and the
   person got fewer than the daily limit of messages from this agent through this plugin today
   (`deferred: daily_limit`, with `notBefore`).

Then the kernel sends through the channel's targeted-send provider as the agent's identity,
with the person's channel user reference from the directory (Teams: the AAD object id), so a
first contact can open the 1:1. The message is marked as AI-generated exactly as every
own-identity send is (`markOwnIdentityMessage`: the channel's own label where the provider
declares `aiLabel`, otherwise the instance's disclosure line). What the provider reports comes
back unchanged: `user_not_found`, `app_not_installed`, `blocked`, `channel_error`.

A deferred send is not queued. The caller runs again (a schedule does) and asks again; the
kernel keeps no message text between runs.

A dry run (`dryRun: true`) makes checks 1–6, sends nothing, counts nothing, and answers
`would_deliver` or the refusal or deferral a real send would get. What only the channel knows
(`app_not_installed`, `blocked`) a dry run cannot tell.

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

`delivered.messageId` is the id a reply of the person carries as `replyToMessageId`
([ADR-0030](0030-kernel-bounds-closing-scopes-and-the-deadline-wait.md), ADR-0415), which is
how an answer is bound to the reminder it answers.

### The send log

Every decided request that is not a dry run is stored (`operator_direct_sends`): plugin, agent,
channel type, person id, instant, outcome and code, message id, the stated correlation, and a
hash of the idempotency key. **Not the text.** The log is the source of the daily count, of the
idempotency answer and of the operator's view of who was written to
(`OperatorDirectSendRecord`). Rows are kept 90 days. A person's rows are part of the user purge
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
- 🟢 **Good:** No model can pick a recipient; no plugin update can widen the reach.
- 🟢 **Good:** "Why did Anna get nothing" has a stored, typed answer.
- 🔴 **Bad:** A fourth grant on the consent surface, with a policy editor instead of a tick box.
- 🔴 **Bad:** Deferred messages need a caller that comes back. A one-shot job that is deferred
  never delivers.
- 🔴 **Bad (accepted residual risk):** inside the policy the plugin decides the text. A granted
  plugin can write misleading text to every allowed person once per day. The disclosure mark,
  the daily limit, the log and the revoke are the answer; the kernel does not review text.
- 🔴 **Bad:** On Teams a first contact still needs the agent's app installed for the person
  (`app_not_installed`). Distributing the app is an operations step outside the kernel.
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
