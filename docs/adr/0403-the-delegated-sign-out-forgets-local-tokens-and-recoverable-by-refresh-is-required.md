# 0403 — The delegated sign-out of `teamsProvisioner@1` forgets local tokens and says so; `recoverableByRefresh` is required

## Status

Proposed

- **Date:** 2026-12-07
- **Deciders:** owner (Marcel Wege), task delegate
- **Supersedes:** —

## Context and Problem Statement

The kernel mirrors the delegated half of `teamsProvisioner@1` structurally
(`platform/teamsDelegatedSignIn.ts`) and asks at runtime which methods the installed M365
connector has. byte5ai/idaria-m365-connector#13 names three places where that contract promises
more than it delivers:

1. `revokeDelegatedSignIn` and `getDelegatedSignInStatus` are synchronous, so neither can reach
   Microsoft. "Revoke" returns an instruction to discard the stored tokens; the tenant's consent
   for the publisher app stays as it was.
2. A device-code flow does not survive a kernel restart, because the flow handle is kept in
   memory on purpose (it carries the device code).
3. `DelegatedTokenExpiredError.recoverableByRefresh` is optional in the mirror, and the kernel
   falls back to deriving it from `reason`.

The owner decided on 2026-12-07 to fix 1 and 3 and to leave 2 open. For 1 there are two ways:
make the call really revoke at Microsoft, or name it for what it does. Which one, and how does
the contract change without breaking a connector or a kernel that is already installed?

What the code says today (connector 0.14.0, the version on the Hub; kernel `main`):

- Nothing in #13 has been changed in the connector since the issue was filed.
- Every connector that throws `DelegatedTokenExpiredError` (0.6.0 to 0.14.0) sets
  `recoverableByRefresh` in the constructor. The "older connector without the boolean" the
  kernel's fallback guards against was never published.
- The kernel's `supportsDelegatedCatalogUpload` requires all six delegated methods, including
  `revokeDelegatedSignIn`. A connector that dropped or renamed that method would switch
  delegated catalog publishing off on every kernel released so far.
- The kernel's mirror of the revoke result (`{ revoked, reason? }`) does not match what the
  connector returns (`{ outcome, adminConsentUrl?, note }`). The sign-out route passes the
  value through as `remote` and describes it as "what Microsoft said", which it is not.

## Decision Drivers

- A signature must not claim an effect it cannot have; the operator must be able to tell that
  the tenant's consent survives a sign-out.
- Least privilege for Graph permissions (as in ADR-0392); tokens stay in the kernel's vault and
  the connector holds none.
- No break for published plugins without a transition: every released connector must keep
  working on the new kernel, and the new connector on every kernel its `compat.core` admits.
- The contract is mirrored, not imported, so version skew is only visible through feature
  detection at runtime. Additions follow the pattern `getTeam`, `uninstallFromTeam`,
  `installToChat` and the delegated half itself used: a new optional method on `@1`.
- Knowledge about the connector's error taxonomy belongs in the connector.

## Considered Options

- **A — Rename, additively.** A new method `forgetLocalDelegatedTokens` next to the old one,
  which stays as a deprecated alias. Still synchronous and local.
- **B — Real revocation.** A new asynchronous method that withdraws the sign-in at Microsoft.
- **C — `teamsProvisioner@2`.** A new service version with the corrected surface, `@1` served
  alongside for a transition.
- **D — Documentation only.** Keep the names, state the limits in the doc comments.

## Decision Outcome

Chosen option: **A**, with the status method documented rather than changed, and
`recoverableByRefresh` made a required part of the contract.

1. **The method.** `teamsProvisioner@1` gains, from connector 0.15.0:

   ```ts
   forgetLocalDelegatedTokens(input: {
     readonly tokens?: DelegatedTokenSet;
   }): DelegatedForgetResult;

   interface DelegatedForgetResult {
     readonly outcome: 'discard-stored-tokens' | 'not-signed-in';
     readonly adminConsentUrl?: string; // only with 'discard-stored-tokens'
     readonly note: string;             // one operator-facing sentence
   }
   ```

   Synchronous and local by contract: no network call, nothing changes at Microsoft. The
   provider holds no tokens; the result tells the caller to discard what it stored and names
   where the surviving consent can be withdrawn. The result has the shape
   `revokeDelegatedSignIn` has returned since 0.6.0.
2. **The old name stays.** `revokeDelegatedSignIn` remains on `teamsProvisioner@1` with the
   same behaviour, marked deprecated. It is not removed within `@1`: released kernels require
   it for the whole delegated feature, and `compat.core` (the plugin-api range) cannot express
   "a kernel that no longer asks for it", because this mirror is not part of plugin-api.
   Removing it is a matter for a later `teamsProvisioner@2`.
3. **The kernel.** `supportsDelegatedCatalogUpload` requires the five methods that do the work
   (`uploadToCatalogDelegated`, `startDelegatedSignIn`, `pollDelegatedSignIn`,
   `getDelegatedSignInStatus`, `refreshDelegatedToken`) and no sign-out method. Sign-out
   prefers `forgetLocalDelegatedTokens`, falls back to `revokeDelegatedSignIn`, and makes no
   provider call when neither exists. The kernel clears its own store in every case, as today.
   The kernel-side names follow (`signOut`, not `revoke`); the mirror of the result takes the
   real shape; `DELETE /api/v1/operator/teams/sign-in` keeps `cleared` and `remote` (the
   provider's instruction, for the UI at the current pin) and adds `tenantGrant: 'unchanged'`
   and the validated `adminConsentUrl`, so the answer states that the consent is still there.
4. **Status.** `getDelegatedSignInStatus` keeps its signature. It is documented as a pure
   description of the token set it is handed: `signedIn: true` means a credential is stored,
   not that Microsoft still accepts it. The kernel answers the operator's status from its own
   store and does not depend on the method.
5. **`recoverableByRefresh`.** A provider of `teamsProvisioner@1` must set the boolean on every
   `DelegatedTokenExpiredError`; `reason` is diagnostic. The kernel decides on the boolean
   alone: a literal `true` refreshes silently, anything else needs a human. The `reason`
   fallback is removed in the same kernel release, because no published connector depends on
   it. The connector pins the mapping of both reasons in a test.
6. **Compatibility.**

   | Kernel | Connector | Sign-out | Token expiry |
   |---|---|---|---|
   | before this ADR | 0.6.0 to 0.14.x | `revokeDelegatedSignIn` | boolean, `reason` fallback unused |
   | before this ADR | 0.15.0 or later | `revokeDelegatedSignIn` (alias) | unchanged |
   | with this ADR | 0.6.0 to 0.14.x | falls back to `revokeDelegatedSignIn` | boolean |
   | with this ADR | 0.15.0 or later | `forgetLocalDelegatedTokens` | boolean |
   | with this ADR | older than 0.6.0 or none | store cleared, no provider call | not applicable |

   Both directions work, so the releases do not depend on each other. The order is: kernel
   release (this ADR and the kernel change in one PR), then connector 0.15.0, then its Hub
   publish. The connector's `compat.core` does not change.
7. **Resuming a device-code flow is not built.** A kernel restart inside the roughly 15 minutes
   of a running flow loses it and the operator starts again. Accepted: the window is short, it
   heals itself with one click, and a `resumeDelegatedSignIn` would need either a durable copy
   of a live credential or a second lookup key for one. #13 stays open for it.

### Consequences

- 🟢 **Good:** the name, the result and the route's answer say the same thing: local tokens are
  gone, the tenant's consent is not.
- 🟢 **Good:** no released connector or kernel changes behaviour; nothing has to be installed
  in a particular order.
- 🟢 **Good:** the kernel no longer carries a copy of the connector's reason taxonomy, and
  sign-out no longer decides whether delegated publishing is available.
- 🔴 **Bad:** `teamsProvisioner@1` carries two names for one operation until a `@2`.
- 🔴 **Bad:** a sign-out still leaves the tenant-wide consent and, at Microsoft, a refresh
  token that stays valid until it expires or an administrator intervenes. The kernel deletes
  its only copy; withdrawing the consent remains a manual step in the Entra portal.
- 🔴 **Bad:** a restart during a device-code flow costs the operator a second start (item 7).
- ⚪ **Neutral:** a provider that omits the boolean is treated as "a human has to sign in";
  that is the safe direction and no published connector is affected.
- ⚪ **Neutral:** the operator UI can show the consent link after a sign-out; it ignores
  `remote` today, so nothing there has to change with this ADR.

## Pros and Cons of the Options

### A — Rename, additively

- 🟢 Honest without new permissions, new network calls or new failure modes.
- 🟢 Follows the established way of extending `@1`; old and new sides interoperate.
- 🔴 The deprecated alias stays for the life of `@1`.
- 🔴 Does not shorten the life of the credential at Microsoft.

### B — Real revocation

- 🟢 "Revoke" would mean revoke.
- 🔴 Microsoft's identity platform documents no endpoint that revokes one refresh token; its
  revocation table lists only user-wide and session-wide routes. The two routes Graph
  offers both overshoot: `revokeSignInSessions` invalidates every refresh token and browser
  session of the signed-in administrator across all applications (and needs
  `User.RevokeSessions.All`), and deleting the permission grant needs
  `DelegatedPermissionGrant.ReadWrite.All`, a tenant-wide permission over every
  application's consent, held for the sake of one sign-out. Neither ends access tokens
  already issued. (Checked against Microsoft Learn on 2026-12-07: "Refresh tokens",
  `user: revokeSignInSessions`, `Delete oAuth2PermissionGrant`.)
- 🔴 Deleting the grant withdraws the tenant's admin consent, which is more than a sign-out:
  the next sign-in needs a consenting administrator again. Deleting the publisher app instead
  reserves its `uniqueName` for 30 days and blocks the next sign-in (byte5ai/idaria#916).
- 🔴 A remote call can fail, so sign-out would gain a partial outcome that the local clear
  must not wait for; the kernel would report two results where one is enough.
- 🔴 Changes in connector, kernel and the tenant's consent screen.

### C — `teamsProvisioner@2`

- 🟢 A clean surface without the alias.
- 🔴 Two service versions to provide, resolve, grant and test through a transition, for one
  rename and one doc comment.
- 🔴 Nothing in #13 needs a break; every other addition to `@1` was made in place.

### D — Documentation only

- 🟢 No code.
- 🔴 The mirrored contract is read through its signatures; a doc comment in the connector does
  not reach a reader of the kernel's call site, and the owner asked for the name to be fixed.

## More Information

- Issue: byte5ai/idaria-m365-connector#13 (items 1 and 3 decided here, item 2 stays open).
- Kernel: `platform/teamsDelegatedSignIn.ts` (mirror, `supportsDelegatedCatalogUpload`,
  `isRecoverableByRefresh`), `platform/teamsProvisionerService.ts` (`DELEGATED_METHOD_NAMES`,
  the list the wrapper forwards), `services/teamsDelegatedSignInService.ts`,
  `routes/operatorTeamsSignIn.ts`.
- Connector: `src/teamsProvisioner/index.ts`, `delegatedAuth.ts`, `errors.ts`,
  `docs/teams-provisioner-delegated-publish.md`.
- Related: [ADR-0014](0014-plugins-are-only-the-delivery-form.md),
  [ADR-0134](0134-agents-own-bots-on-channels.md),
  [ADR-0392](0392-a-chat-install-runs-as-the-signed-in-admin-when-the-sign-in-allows-it.md)
  (the same sign-in and its scopes),
  [ADR-0275](0275-provider-oauth-tokens-live-in-the-kernel-scope-only.md) and
  [ADR-0300](0300-entra-directory-people-anchor-channel-identities-and-per-person-tokens.md)
  (other token classes; not touched).
