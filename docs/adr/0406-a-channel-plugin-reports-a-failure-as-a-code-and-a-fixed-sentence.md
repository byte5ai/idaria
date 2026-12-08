# 0406 — A channel plugin reports a failure as a code and a fixed sentence

## Status

Accepted

- **Date:** 2026-12-07
- **Deciders:** Marcel Wege (owner, "an ADR for all channel plugins", 2026-12-07); idaria
  maintainers. Traces to byte5ai/idaria-channel-teams#104 and #103.
- **Supersedes:** none; the counterpart of ADR-0404 (kernel to channel) for the direction
  channel to kernel, and the sibling of
  [ADR-0078](0078-tool-errors-reach-the-model-by-provenance.md) for results that are not tool
  results.

## Context and Problem Statement

A channel plugin answers the kernel through provider contracts: a send, a reaction or a card
update ends in `{ outcome: 'unreachable', code, message }`; a roster carries `statusDetail`; an
own-bot provider answers `message` and `detail`; readiness and directory lookups name why they
failed. The kernel hands these strings on: into the tool result an agent's model reads, into a
workflow step's refusal, into a team-room check, into the operator UI.

The contracts say "operator-readable, no secret" at most, and nothing about where the text
comes from. All six channel plugins fill these fields from the caught error (checked on their
`main` on 2026-12-07; between three and eight places each), and the kernel does the same when a
provider throws. A platform's error text is foreign text: the plugin did not write it and
cannot know what it holds.

What may a channel plugin put into such a field, and does the kernel rely on it?

## Decision Drivers

- Foreign text does not reach a model or a person by way of an error field (the principle of
  ADR-0078 and ADR-0404).
- An operator must still be able to tell what failed and find the full detail.
- Published plugins keep working; no contract type breaks.
- One rule for every channel, checkable in review and in a test.

## Considered Options

- **A — A rule for plugins only:** code plus a fixed sentence; the kernel forwards what it
  gets.
- **B — The rule, and the kernel bounds what it receives** before it hands it on.
- **C — The kernel drops plugin text altogether** and words every failure itself from the code.

## Decision Outcome

Chosen option: **B**, because the rule alone protects nobody on an installation that runs a
plugin written before it, and dropping the text (C) would leave operators with codes only the
plugin can explain.

**1 — What a plugin puts into the field.**

- **A stable code.** Lower snake case, one per failure class, never built from platform text
  (`forbidden`, `not_found`, `rate_limited`, `platform_error`, `not_configured`, …). Where the
  contract has a `code` field it goes there. `ConversationRoster` gets an optional
  `statusCode`; other fields without a code slot may carry an HTTP status in the sentence.
- **A fixed sentence** the plugin wrote for that code, in English, operator-readable. It may
  contain the HTTP status and values the kernel passed in with the request. It contains no text
  of the platform's error, no part of a response body, no URL, no token and no platform id.
- **The original goes to the plugin's log,** with the same code, so the log line is found from
  what the operator sees. Diagnostic fields are logged from an allow-list (name, code, status,
  request id), never the whole error object.

**2 — What the kernel does at the boundary.**

- Every string a channel provider returns in one of the fields below passes one kernel
  function before it is stored, shown or given to a model: reduced to one line, cut at 300
  characters, and withheld when it is exception-shaped (the check ADR-0078 uses for returned
  tool errors) or carries what rule 1 excludes on sight (a URL, a bearer credential, an HTML
  page). A withheld text is replaced by `the channel reported <code>`, and the kernel logs that
  it withheld one, with the channel type (which names the plugin that holds it), the operation
  and the code, not the text. A code that is not lower snake case (one optional namespace
  segment) becomes `channel_error`.
- A provider that **throws** is never quoted: the kernel answers `channel_error` with its own
  sentence and logs the error. This replaces the places that forward `err.message` today.
- The bound is a net, not the rule. It cannot tell a secret from a word, so a plugin that
  passes foreign text still breaks this record; the bound only limits how much of it travels.
- **What an operator sees:** code, the plugin's sentence, time, and which plugin. The full
  failure is in the server log under that code. The admin UI shows no raw platform text.

**3 — Scope.**

| Covered | Contract surface |
|---|---|
| Send, reaction, card update, question card, targeted and scoped send | `outcome: 'unreachable'` → `code`, `message` (`plugin-api` `conversationSend.ts`, `targetedSend.ts`, `questionCard.ts`; `channel-sdk` `conversationSend.ts`, `targetedSend.ts`) |
| Roster | `ConversationRoster.statusDetail`, `statusCode` |
| Own bots and co-invite | `AgentIdentityRefusal.message`, `AgentIdentityStatus.detail`, co-invite `detail` |
| Readiness, directory and people sources, role holders | their failure text and refusals |
| A plugin's own status shown to operators (connection state, last error, its admin routes) | same rule; the kernel cannot bound it, review does |

Not covered: tool results of any plugin (ADR-0078 governs them), activation failures
(ADR-0046), and what `chat()` reports to a channel (ADR-0404). A text a plugin shows a person in
its own tab or message is the plugin's notice and follows the same principle, outside this
contract. Integration and tool plugins are asked to follow the rule in their structured results
(boilerplate guides) but are not bound by this record.

**4 — Transition.** No type changes shape; `statusCode` is optional. A published plugin keeps
loading and its fields keep arriving, bounded by the kernel from the release that carries this
record. Each channel plugin replaces its raw texts in a patch release; places that pass a
response body go first. The kernel bound stays after all six are done.

### Consequences

- 🟢 **Good:** Platform error text stops reaching models and the operator UI from every
  channel, on existing installations with the kernel release already.
- 🟢 **Good:** Codes become stable, so an agent or a workflow can react to a failure class
  instead of reading prose.
- 🔴 **Bad:** An operator no longer reads the platform's own words in the UI and needs the log
  for them. The code and the logged line must match, or diagnosis gets harder.
- 🔴 **Bad:** The exception-shape check can withhold a harmless sentence that looks like a
  record; the code still arrives.
- ⚪ **Neutral:** Six plugin releases follow; a test per plugin injects a failure with a marker
  text and searches the returned value for it.

## Pros and Cons of the Options

### A — Rule for plugins only

- 🟢 No kernel change.
- 🔴 Nothing changes on an installation until every plugin is updated; third-party channel
  plugins are covered by trust alone.

### B — Rule plus a kernel bound

- 🟢 Effective at once and for plugins nobody here reviews.
- 🔴 A second, weaker layer that must not be mistaken for the rule.

### C — Kernel words everything from the code

- 🟢 No plugin text travels at all.
- 🔴 The kernel would need a sentence for every code of every platform; unknown codes become
  "an error occurred", which is the state #1 of the Teams plugin started from.

## More Information

- Rule in the contracts: JSDoc on the fields named above; plugin guides
  `middleware/assets/boilerplate/{integration,tool}/CLAUDE.md`.
- Kernel places that forward provider text today: `middleware/src/channels/`
  (`targetedDeliveryService.ts`, `scopedSendService.ts`, `ownIdentityDirectSend.ts`),
  `middleware/src/agentTeams/roomAccess.ts`, `middleware/src/conductor/sayService.ts`.
- Related: ADR-0404, ADR-0078, ADR-0046, ADR-0134, ADR-0135.
