# 0363 — byte5's own instance runs released images on Azure; the Fly instance and its deploy script are retired

- **Date:** 2026-11-30
- **Deciders:** Marcel Wege (owner decision, 2026-11-30)
- **Replaces:** byte5's Fly instance, deployed from a commit of `main` by a deploy script of its own

## Context

byte5 ran two instances of idaria: a Fly instance that grew out of the first prototype, and an
Azure host (`idaria.byte5.net`) set up in October 2026 as the production target. Every change was
deployed to and verified on the Fly instance, built from a commit of `main` by a script with a lock,
a config-diff gate and live checks that existed for those apps only. byte5 should run one instance,
consistent with Teams, Entra and the channels, and run what administrators run: the published images and
the self-updater. Which instance is byte5's, and how does a change reach it?

## Considered Options

- **A — Azure is the instance, on released images; the Fly instance and its script go.**
- **B — Keep both: Fly as staging for commits of `main`, Azure as production:** a commit could be
  tried with real channels before its release, but it lost because two instances compete for the
  same Teams tenant and bot identities, two sets of secrets, plugins and data must be kept apart, and
  the deploy script stays.
- **C — Keep Fly as the instance, drop Azure:** lost because it keeps the prototype's names and a
  private, unversioned deploy recipe, and a self-update's pin does not survive a later `fly deploy`.

## Decision

Chosen option: **A**, because byte5 then exercises the release, image and self-update path on every
update, the path administrators depend on, and nothing instance-specific remains in the repository.

byte5's own instance is `idaria.byte5.net` (API `api.idaria.byte5.net`) on Azure, built up fresh;
the Fly instance's state was archived, not restored. It runs only published release images and is
updated through Admin → Update, the self-update path every Compose administrator has
([ADR-0156](0156-operator-triggered-self-update-through-an-isolated-updater.md)), so its `/health`
reports a release tag. A change is live there only after it is merged to `main`, tagged in a
release a code owner cuts and applied by an update; deploying a commit to it is not a supported path. The
Fly apps and their deploy script are gone. Fly stays a deployment target of the product: its deploy
command, templates and the updater's Fly engine are unchanged. The infrastructure description of
the Azure host stays outside the public repository.

## Consequences

- 🟢 **Good:** One instance, one set of bot registrations and redirect URIs, no script in the
  repository that names private apps.
- 🔴 **Bad (accepted residual):** No instance runs an unreleased commit. Live verification of a
  change happens after its release; before that it is local (Compose) or in CI. A merge alone
  produces no release and therefore no update.
- 🔴 **Bad (accepted residual):** The deploy script's live checks (a `wss://` upgrade answered 401
  without a session, `Secure` cookies on both hosts) no longer run after every deploy.

## Rules

The rules that implement this decision: [DEP-13](../areas/deployment.md#dep-13),
[DEP-14](../areas/deployment.md#dep-14).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
