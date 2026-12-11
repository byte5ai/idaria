# 0112 — Secrets at rest: a namespaced encrypted vault and a separate keychain key; production refuses dev keys

- **Date:** 2026-11-25
- **Deciders:** idaria maintainers (recorded retroactively from the code on main; the vault ships
  since v0.1.0, the keychain key is #578, key-posture reporting #1385 / #1387)
- **Replaces:** —

## Context

The kernel holds provider keys, plugin setup secrets, OAuth tokens, its session signing key,
hashed API keys and, since the credential keychain (#578), personal and service credentials that
agents use through a broker. System prompts and plugin configuration are read on every turn and leak
easily through logs and transcripts. A local `docker compose up` must work without key management,
yet a production instance must not silently run on a key stored next to the data, and one leaked
key should not unlock every class of secret.

Where do secrets live, who can read which ones, which key protects them, and what happens when no
key was configured?

## Considered Options

- **A — One encrypted file vault namespaced per plugin, a second master key for the credential
  keychain, env keys mandatory in production:** no external dependency, works on desktop, Compose
  and Fly; single-file and single-writer.
- **B — One master key for everything:** one secret to manage; lost because one leak unlocks
  plugin secrets and every brokered credential.
- **C — An external secret manager (cloud KMS, HashiCorp Vault) as the only backend:** rotation,
  audit and HSM backing come with it; lost because it rules out offline and desktop installs and
  makes a hard dependency of the open-source default.
- **D — Secrets in Postgres or the install registry next to the configuration:** one store; lost
  because every config read, export and backup would carry secrets.

## Decision

Chosen option: **A**, because it keeps secrets out of prompts, manifests, agent configs and the
non-secret registry, lets a plugin read only its own secrets, runs without key management locally,
and refuses a production boot without real keys.

Secrets live in one encrypted vault file, namespaced by plugin or agent id: a plugin's `ctx.secrets`
reaches only its own namespace, keys can be listed but values cannot, and uninstall purges the
namespace. At install, setup fields of type `secret` and `oauth` go to the vault; all other
configuration goes to the install registry. A kernel-only scope, unreachable by any plugin, holds
the session signing key and Entra refresh tokens. Two different master keys protect
two trust domains: `VAULT_KEY` the vault (plugin-owned provider secrets), `CREDENTIAL_KEYCHAIN_KEY`
the credential keychain (broker-mediated credentials, each sealed individually). Each key comes from
the environment; without it a dev key file under the data directory is reused or created with a loud
warning; in production only the environment value counts and boot fails naming the missing key.
The public `/health` says nothing about key sources; the authenticated
`GET /api/v1/admin/vault-status` reports them and is production-ready only when both come from the
environment. Vault writes announce key names, never values, inside the kernel so derived caches
drop. The optional nightly backup uploads ciphertext, never a master key.

## Consequences

- 🟢 **Good:** A plugin cannot read another plugin's secrets or the kernel's signing key.
- 🟢 **Good:** A copied data volume or backup bucket is useless without the env key.
- 🔴 **Bad (accepted residual):** The Compose stack sets `NODE_ENV` to `development` so it boots
  without keys; such an install runs on a key file stored beside the vault it encrypts until the
  administrator sets both keys and drops the override.
- 🔴 **Bad (accepted residual):** The vault is one file on one volume, loaded once into process
  memory and rewritten whole on every change. Nothing coordinates two kernel processes writing it,
  and the design is sized for about 100 namespaces.
- 🔴 **Bad (accepted residual):** There is no re-keying tool. The keys must stay stable: losing or
  changing one makes the vault or keychain entries unrecoverable.
- ⚪ **Neutral:** The kernel process holds the master keys and decrypted values in memory;
  namespace isolation is an API guarantee, not a process boundary.

## Rules

The rules that implement this decision: [AUT-22](../areas/auth-secrets.md#aut-22),
[AUT-23](../areas/auth-secrets.md#aut-23), [DEP-12](../areas/deployment.md#dep-12).

## Changes

- 2026-12-11, #2978: wording follows the glossary (docs/terminology.md); no change of the decision.
