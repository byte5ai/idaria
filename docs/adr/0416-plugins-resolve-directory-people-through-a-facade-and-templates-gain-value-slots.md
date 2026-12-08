# 0416 — Plugins resolve directory people through a facade; workflow templates gain value slots

## Status

Accepted

- **Date:** 2026-12-08
- **Deciders:** Owner (byte5), decision of 2026-12-08 on the plan "Pleo receipts follow-up"
  (gaps L4 and L8: a plugin cannot turn a mail address into a person; a template cannot offer
  a deadline, a schedule, a number or a person as a setting)
- **Supersedes:** none. Extends
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)
  (a plugin-facing read of the directory),
  [ADR-0132](0132-conductor-workflow-templates-are-slot-parameterized-data.md) and
  [ADR-0252](0252-conductor-templates-map-people.md) (a fourth placeholder grammar).

## Context and Problem Statement

Two gaps stand between "a plugin ships a workflow an operator can switch on" and today's
contracts. Both are about people and settings a plugin cannot know in advance, so they are
recorded together.

**People.** A plugin that connects a business system gets people as mail addresses (the
employees of an expense tool). To address them it needs the kernel's person: the row of
`directory_people` (ADR-0300). The directory is read today by the turn path, the link picker
and the admin view; no plugin can reach it. The channel-sdk's `PeopleDirectoryProvider` goes
the other way (a channel plugin offers a name search to the operator's picker). ADR-0300 also
notes that a person may have no mail; falling back to the UPN is described there and built
nowhere.

**Settings.** A template (ADR-0132) parameterises references (`slot:<kind>:<key>`) and prose
(`slot:text:<key>`). A workflow that reminds after 48 hours, escalates after 7 days, runs on
weekdays at 9:30 in Berlin, escalates to a named person and can run in a report mode first has
five settings that are none of these. Today the author hard-codes them, and the operator edits the graph after instantiating.

How does a plugin learn which directory person a mail address belongs to without being able
to browse the directory, and how does a template declare typed settings?

## Decision Drivers

- The directory is a list of every colleague. A plugin needs to confirm addresses it already
  holds, not to enumerate or search people.
- A miss must say why: "no such person", "two people", "left the company" and "the directory
  cannot answer" lead to different lines in an operator's report, and an empty answer would
  hide all four.
- What a plugin sees of a kernel service is exactly its SDK contract
  ([ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md)).
- The kernel calls no outside system for a lookup (ADR-0300: the source is the channel's, the
  store is the kernel's).
- ADR-0132's substitution is a structural walk of designated fields, never a string replace;
  the grammars stay disjoint. A number must arrive as a number.
- ADR-0252: who is written to is chosen by the operator at instantiation, never by the template
  author and never by the builder chat.
- A schedule without its time zone is ambiguous
  ([ADR-0250](0250-conductor-schedules-retain-their-timezone.md)).

## Considered Options

People:

- **P1 — A kernel facade `directoryPeople@1`** that resolves stated mail addresses against the
  synced directory
- **P2 — Give plugins the channel-sdk people search** (`PeopleDirectoryProvider.search`)
- **P3 — Let each plugin ask Microsoft Graph** with its own credential
- **P4 — Address people by mail address in the send service** and resolve inside the kernel
  only

Settings:

- **S1 — Typed value slots** (`slot:value:<key>`: duration, schedule, number, choice, person) as a
  fourth grammar with its own designated fields
- **S2 — Text slots for everything** (`slot:text:<key>` holding `PT48H` or `7`)
- **S3 — A settings object per workflow** outside the graph that actions read at run time

## Decision Outcome

Chosen: **P1** and **S1**.

### `directoryPeople@1`

The kernel publishes `directoryPeople@1` (`@idaria/plugin-api`, `directoryPeople.ts`) with two
members, `resolveByEmail(emails)` and `currentTurnPerson()`. It is a frozen facade with exactly
these members, bound to the calling plugin (ADR-0408); the directory store is not reachable
through it.

- **Confirm, not browse.** The call takes up to 200 addresses and answers one entry per address
  in the stated order. There is no search by name, no listing, no paging. A plugin learns about
  a person only what it needs to address them: `personId` (`directory_people.id`), `tenantId`
  and `objectId` (Entra: the AAD object id). No display name, mail or UPN is returned: the
  plugin has the name of the system the address came from, and the directory's spelling of it
  would be one more attribute to learn by probing.
- **A daily quota.** A plugin may ask about a bounded number of distinct addresses per day
  (instance setting `directory_resolve_daily_limit`, default 2000). A call that would exceed it
  resolves nothing and answers `unavailable: quota_exceeded`. The kernel logs the day's count
  per plugin.
- **Matching.** Exact and case-insensitive, after trimming. First on `mail`. Only for an
  address that no person has as mail, on `upn`; the answer says which (`matchedOn`). This is
  the UPN fallback ADR-0300 left open: an account without a mailbox, or one whose sign-in name
  is the address the business system knows. Aliases (`proxyAddresses`) are not synced and do
  not match.
- **One active person or a reason.** `resolved` only when exactly one *active* person matches.
  Otherwise `unresolved` with a reason from a closed union: `not_found`, `ambiguous` (several
  active people; the kernel does not pick), `inactive` (the only match is deprovisioned or
  disabled), `invalid_email`.
- **The directory may be unable to say.** The whole call answers `unavailable` with a code
  (`not_declared`, `no_directory`, `never_synced`, `invalid_request`, `quota_exceeded`, `failed`) instead of a
  list of misses. An answer carries `syncedAt`, the last completed sync, because a colleague
  who joined after it is `not_found` until the next one (6 hours, ADR-0300).
- **Reads the store only.** No Graph call, no call to a channel plugin. A deprovisioning the
  sync has not seen yet is not known here either.
- **The sender of a turn.** `currentTurnPerson()` answers the active directory person the
  current turn answers, from the turn's identity as the kernel holds it
  ([ADR-0409](0409-a-turns-identity-is-the-kernels.md), ADR-0300 "Turns"), or `undefined`
  outside a turn and for a sender who is no active person. A tool that must know "is this
  record the sender's" compares `personId`s. It does not compare a channel user id with
  `objectId` itself: on Teams the sender's channel id is the AAD object id only when the
  platform states one, and that rule is the kernel's to apply.
- **Declared.** A plugin asks with `permissions.directory: { resolve: [email] }` in
  `manifest.yaml`; the install step shows it. Without the declaration the service answers
  `not_declared`. There is no separate operator grant: the call confirms membership of an
  address the plugin already holds, returns two ids and no attribute, is bounded per day, and
  plugins run in the kernel's process today
  ([ADR-0411](0411-plugins-run-in-the-kernel-process-until-the-hub-opens-to-third-parties.md)).
  **If the Hub opens to third-party publishers, this becomes an operator grant.** Sending to a
  resolved person has its own consent in any case
  ([ADR-0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md)).
  A version that newly declares it needs the update confirmation (reason `adds_directory`).
- **Logged, not audited per address.** Each call writes one log line (plugin, number of
  addresses, numbers per outcome). Addresses are not logged.

The channel-sdk's `PeopleDirectoryProvider` and `GET /people` are unchanged: they serve the
operator's picker by name, through the channel plugin, and return a routing key
(`principalRef`). The facade serves plugin code by address, from the kernel's store, and
returns the directory person.

### Value slots in templates

A template may declare **value slots** in `slots.values`
(`@idaria/conductor-core`, `templateValueSlots.ts`), and its graph refers to one with the token
`slot:value:<key>`. A field holds the token and nothing else. Instantiation replaces the field
with the mapped value in its own JSON type.

| Type | Mapped value | Substituted as | Designated fields |
|---|---|---|---|
| `duration` | ISO-8601 duration, optional `min` / `max` | that string | `step.timer.duration`, `step.human.reminderInterval`, `step.human.deadline`, a string value in `step.input` |
| `schedule` | `{ cron, timezone }`, IANA zone required | `trigger.cron` and `trigger.timezone` of that trigger | `trigger.cron` |
| `number` | JSON number, optional `min` / `max` / `integer` | a number | a value in `step.input` |
| `choice` | the `value` of one of 2–12 declared options | that string | a value in `step.input` |
| `person` | one directory person, or a list with `multiple` | `directory:<directory_people.id>`, or an array of them | a value in `step.input` |

- **A fourth grammar, disjoint from the three of ADR-0132.** `slot:value:` is recognised only
  in the designated fields above and only as the whole value. The same string inside prose is
  prose. A run token (`{{…}}`) in the same field is not combined with it.
- **Typed in, typed out.** The mapping (`values` in the slot mapping) is validated against the
  declaration before the graph is built: a duration parses and is in range, a cron expression
  and a zone are valid, a number is in range, a choice is one of the options, a person exists and is active
  (`TemplateValueSlotProblem`). A failed value is a missing-slot answer for that key, like an
  unmapped ref slot; nothing is instantiated.
- **Defaults.** Duration, schedule, number and choice slots may carry a default; a slot with a default
  is never reported missing. A schedule default may leave the zone out: the form then starts
  with the instance's zone, and the operator's mapping always states one.
- **People are the operator's choice.** A person slot has no default, and the builder chat
  leaves it unfilled, as ADR-0252 rules for `slot:person:`. An `optional` person slot may stay
  empty (`null`, or `[]` with `multiple`).
- **Two person placeholders, two meanings.** `slot:person:<key>` (ADR-0252) stays the recipient
  of a *human step* and maps to a routable principal. A `person` value slot is an *input of an
  action* and maps to a directory person, which is what a plugin action can address
  (ADR-0420). A template that needs the same human in both places declares both.
- **Integrity gate.** `checkTemplateManifest` treats value slots like the others: no duplicate
  keys, every token declared and every declared slot used, a token only in a field designated
  for its type, a default valid for its type.
- **The form.** The instantiate form renders one control per type (duration, schedule editor
  with zone, number, option list, person picker over the directory) and the `people` slots of ADR-0252,
  which it does not show today.

### Consequences

- 🟢 **Good:** A plugin maps the people of a business system to colleagues without seeing the
  directory, and every miss arrives with a reason an operator view can show per person.
- 🟢 **Good:** A plugin-shipped workflow is set up in a form: deadlines, schedule with zone,
  limits and people, validated before anything is published.
- 🟢 **Good:** The UPN fallback of ADR-0300 exists in one place.
- 🔴 **Bad:** Four placeholder grammars for a template author to tell apart, and two ways to
  name a person.
- 🔴 **Bad (accepted residual risk):** a plugin can test whether an address belongs to a
  colleague, 200 per call and up to the daily quota, for example along a naming scheme. From
  `inactive` it also learns that a person left or was disabled. The declaration makes the
  access visible, the quota bounds it and the log counts it; it is not prevented.
- 🔴 **Bad:** People whose business-system address is an alias, or who are guests, do not
  resolve; they end up in the caller's "not found" report.
- 🔴 **Bad:** The answer is as old as the last sync; a person removed from the tenant an hour
  ago still resolves.
- ⚪ **Neutral:** Without Postgres or without a directory source the facade answers
  `no_directory`. A `person` value slot cannot be mapped on such an instance.
- ⚪ **Neutral:** The contract types land first (plugin-api 1.122.0, `conductor-core`). The
  facade, the `values` member of `TemplateSlots` and `TemplateSlotMapping`, the substitution
  and the form follow in their own changes; until then a manifest must not declare value slots.

## Pros and Cons of the Options

### P1 — `directoryPeople@1` facade

- 🟢 Confirms without exposing; typed misses; no outside call.
- 🔴 One more service and facade to keep in step with its contract.

### P2 — The channel-sdk people search for plugins

- 🟢 Exists.
- 🔴 A name search is browsing; it calls Graph per query, returns a routing key instead of the
  person, and has no "inactive" or "ambiguous".

### P3 — Each plugin asks Graph

- 🟢 Always current.
- 🔴 Every integration plugin would hold a directory credential, and the kernel's person (the
  key of per-person tokens and of the send policy) would still be unknown to it.

### P4 — Resolve inside the send service only

- 🟢 No id leaves the kernel.
- 🔴 A plugin also has to recognise the *sender* of a turn as "this employee", and to report
  unmatched people before it sends anything (a dry run, a setup check); both need the answer,
  not only the send.

### S1 — Typed value slots

- 🟢 Validated values in their own JSON type; a form control per type.
- 🔴 A fourth grammar and more of the integrity gate.

### S2 — Text slots for everything

- 🟢 No new grammar.
- 🔴 `slot:text:` is designated for prose fields only; a duration typed as text is validated
  nowhere, a number arrives as a string, a schedule loses its zone, and a person typed as text
  is a name.

### S3 — A settings object outside the graph

- 🟢 Settings can change without republishing.
- 🔴 A second place a workflow's behaviour lives in, invisible on the canvas and outside
  validation, versioning and the template gate.

## More Information

- [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md),
  [ADR-0301](0301-a-directory-person-connects-bound-to-their-teams-sso-token.md),
  [ADR-0302](0302-a-turn-origin-channel-type-is-checked-against-the-calling-plugin.md),
  [ADR-0408](0408-plugin-facing-kernel-services-are-contract-facades.md),
  [ADR-0132](0132-conductor-workflow-templates-are-slot-parameterized-data.md),
  [ADR-0252](0252-conductor-templates-map-people.md),
  [ADR-0250](0250-conductor-schedules-retain-their-timezone.md),
  [ADR-0420](0420-an-operator-process-lets-an-agent-write-to-directory-people-on-an-operator-grant.md).
- Contracts: `middleware/packages/plugin-api/src/directoryPeople.ts` (plugin-api 1.122.0),
  `middleware/packages/conductor-core/src/templateValueSlots.ts`.
- Existing code the implementation builds on: `middleware/src/directory/directoryStore.ts`,
  `middleware/src/channels/pluginServiceFacades.ts`,
  `middleware/test/pluginServiceFacades.test.ts` (grows by this facade),
  `middleware/packages/conductor-core/src/template.ts`, `textSlots.ts`.
