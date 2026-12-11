# 0102 — Credential keychain: the broker stamps the secret onto the request; only the owner approves an ask

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (#578, #778; "no break-glass" is maintainer decision D2); the
  owner for the agent path (2026-11-27) and personal credentials (Marcel Wege, 2026-12-07)
- **Replaces:** —

## Context

Agents should act with credentials of a person or the organisation. Handing them the secret puts
it into a model context, a transcript and every tool.
The secret must never reach the caller, a credential must be usable only where declared, and its
owner alone, not an administrator, decides about it. How can an agent use a credential it must never see,
and who decides that it may?

## Considered Options

- **A — A fail-closed egress broker that stamps the secret itself; owner-approved asks; own grants.**
- **B — The secret through a tool result, with masking:** it enters the context and every log.
- **C — Grants as capability strings, or asks as Conductor awaits with an administrator override:** no
  expiry, purpose or revocation trail; an override makes "personal" mean "unless an administrator
  disagrees".
- **D — A broker tool every agent has, or no agent path:** the first breaks
  [ADR-0016](0016-least-privilege-and-the-agent-envelope.md); the second defeats the purpose.
- **E — An agent principal, or no account grant check for service credentials**: anyone talking to the agent would use the credential; the broker would be
  weakest for agent calls.
- **F — Serve only `service` credentials** (the original broker): ended, because an approved ask
  recorded a grant nobody could use. Rolling asks back would give up agents acting with a
  person's token under their consent.
- **G — A personal credential under any grant of the account, or through a separate consumer:** the
  first widens an approval without the owner; the second moves the secret out of the broker.

## Decision

Chosen option: **A**: one place ever sees a secret, and an approval covers what the owner was
shown.

`service` credentials belong to the organisation, `personal` ones to exactly one owner. The
broker serves a credential with an egress declaration (for a personal one, set by its owner),
checks grant, host, method and path, stamps the secret and returns only the scrubbed response.
Agents reach it only as capability `credentialBroker@1`, granted per agent for named credentials. Every call runs as the idaria account the turn speaks for; without
one, every credential is refused. A personal credential passes three gates: the administrator attached
it to the agent, its owner approved this person through this agent, the request fits the owner's
declaration. Only the owner, told by a `system` notice, decides an ask.

## Consequences

- 🟢 **Good:** A wrong host is a denial, not an exfiltration.
- 🔴 **Bad (accepted residual):** No break-glass: an owner who has left blocks their credentials.
- 🔴 **Bad (accepted residual):** Secrets under 8 characters cannot be scrubbed reliably; the broker
  refuses them at use, refusal at creation waits for a creation surface.
- 🔴 **Bad (accepted residual):** Vendor headers (such as `Notion-Version`) need a per-credential
  allow-list that does not exist.
- 🔴 **Bad (accepted residual):** A service credential is granted per account, not once per agent
  (a group grant does not help); unlinked channel accounts use none; one more grant UI.
- 🔴 **Bad (accepted residual):** One credential through two agents is asked twice; the
  one-open-ask lock is per process.
- 🔴 **Bad (accepted residual):** A grant binds an agent's id, not what the agent is: changed
  instructions or tools act under the approval, within the declaration, until the owner revokes.
- 🔴 **Bad (accepted residual):** A standing grant's revocation is missed by a request past
  the grant read; `once` grants have no such window.
- 🔴 **Bad (accepted residual):** No surface creates credentials yet: a usable personal credential
  needs a rule-following out-of-band insert.
- 🔴 **Bad (accepted residual):** Grants from before the agent binding stay unusable (ask again);
  old metrics and audit rows keep a retired denial reason.

## Rules

The rules that implement this decision: [AUT-11](../areas/auth.md#aut-11),
[AUT-13](../areas/auth-credentials.md#aut-13), [AUT-14](../areas/auth-credentials.md#aut-14),
[AUT-15](../areas/auth-credentials.md#aut-15), [AUT-16](../areas/auth-credentials.md#aut-16),
[AUT-17](../areas/auth-credentials.md#aut-17), [AUT-18](../areas/auth-credentials.md#aut-18),
[AUT-19](../areas/auth-credentials.md#aut-19), [AUT-20](../areas/auth-credentials.md#aut-20),
[AUT-21](../areas/auth-credentials.md#aut-21), [WUI-33](../areas/web-ui-admin.md#wui-33).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
