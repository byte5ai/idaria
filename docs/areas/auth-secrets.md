# Authentication and secrets — rules (secrets at rest, MCP client metadata)

<!-- Part 3 of the auth spec; see auth.md for the list of parts and the "Tested by" form. -->

**Code:** `middleware/src/secrets` (`fileVault.ts`, `vault.ts`, `vaultWriteEvents.ts`, `vaultBackup.ts`),
`middleware/src/credentials/crypto.ts`, `middleware/src/auth/coreAuthScope.ts`, `middleware/src/routes/vaultStatus.ts`,
`middleware/src/services/mcpCimd.ts`
**Decisions:** [ADR-0112](../adr/0112-secret-vault-and-credential-keychain-two-master-keys.md) secrets at rest,
[ADR-0007](../adr/0007-mcp-client-id-metadata-documents.md) client ID metadata documents

## Secrets at rest

<a id="aut-22"></a>**AUT-22** — The vault is one file, `vault.enc.json`, encrypted as a single AES-256-GCM blob
(32-byte key) with a random 12-byte IV per write, written atomically (temp file and rename); concurrent writes in one
process are serialised. The interface is namespaced by plugin or agent id: a handle never crosses a namespace (a
plugin's `ctx.secrets` is bound to its id), there is `listKeys` but no listing of values, rotation replaces one key,
and uninstall purges the namespace. Setup fields of type `secret` and `oauth` go to the vault at install; everything
else goes to the installed registry, which holds only non-secret configuration. The kernel-only scope `core:auth`
holds the session signing key and Entra refresh tokens; its colon puts it outside the plugin id format and no plugin
context is built for it (further kernel scopes exist, such as `core:skills`).
*Source: ADR 0112.*
Tested by: `test/fileVaultPersistRace.test.ts` › a slow write cannot rename a stale snapshot over a newer one · many interleaved writes all land
Tested by: `test/pluginContextRuntimeWrite.test.ts` › secrets.set writes to vault under the plugin id · secrets.delete removes from the plugin namespace
Tested by: `test/runtimeSecretsRoute.test.ts` › PATCH routes secret-typed values to the vault and non-secret values to registry config
Tested by: none for the file format and per-write IV, the uninstall purge, the absence of value listing, and the `core:auth` isolation

<a id="aut-23"></a>**AUT-23** — Two master keys, deliberately different: `VAULT_KEY` protects the vault (dev file
`.dev-vault.key`); `CREDENTIAL_KEYCHAIN_KEY` protects the credential keychain (same cipher, each secret sealed
individually with its own IV and tag; dev file `.dev-credential-keychain.key`). Resolution: the env value (base64,
exactly 32 bytes, else boot fails), else an existing valid dev-key file under the data directory, else a fresh one
(mode 0600) with a loud warning; with `NODE_ENV=production` only the env value is accepted and boot fails naming the
missing variable. The public `/health` says nothing about key sources; the session-gated `GET
/api/v1/admin/vault-status` reports `master_key_source` and `keychain_key_source` (`env`, `dev-file-existed`,
`dev-file-created`), and `production_ready` is true only when both are `env`. The vault emits key names (or
`purged`), never values, after a write, also when persisting failed, so derived caches drop; the observer is not part
of the vault interface. The optional nightly backup (`VAULT_BACKUP_ENABLED`) uploads ciphertext, the installed
registry and the built-in opt-outs, never a master key. Accepted: Compose sets `NODE_ENV=development`, so such an
install runs on key files beside the vault until both keys are set; the vault is one file rewritten whole, with no
coordination between two kernel processes; there is no re-keying tool, so losing a key loses the data; the kernel
process holds keys and decrypted values in memory.
*Source: ADR 0112.*
Tested by: `test/credentialCrypto.test.ts` › writes its dev key to a DIFFERENT file than the provider vault · produces a different ciphertext each call · refuses a tampered ciphertext · refuses to decrypt with the wrong key · prefers CREDENTIAL_KEYCHAIN_KEY when set · rejects an env key that does not decode to exactly 32 bytes · creates a dev key file on first use, then reuses it · refuses to fall back to a dev key file when productionMode is true · the production error names CREDENTIAL_KEYCHAIN_KEY, not VAULT_KEY
Tested by: `test/platformHealth.test.ts` › does not publish master-key posture on the public endpoint
Tested by: `test/vaultStatusRoute.test.ts` › VAULT_KEY set, CREDENTIAL_KEYCHAIN_KEY unset → not production ready · CREDENTIAL_KEYCHAIN_KEY set, VAULT_KEY unset → not production ready · both keys from env → production ready
Tested by: `test/secretVaultWriteEvents.test.ts` › set, setMany and deleteKey emit the touched keys; purge emits purged · the in-memory map already changed, so derived caches must still drop
Tested by: none for the session gate on `vault-status` and the backup content

## MCP client metadata

<a id="aut-12"></a>**AUT-12** — The CIMD document `GET /.well-known/idaria-mcp-client` is served without a session
through one public-path entry built from `CIMD_METADATA_PATH`, never a sibling path. Its reachability probe reuses
`assertPublicHttpsUrl` and answers "not reachable" without a configured public base or for plain http, private,
loopback, link-local, CGNAT, `.internal`/`.local` or such resolved hosts. MCP OAuth tokens stay in the vault;
`mcp_oauth_tokens` holds refs only. No token, `code` or `code_verifier` reaches a log line: OAuth error text goes
through `secretRedaction.ts`.
*Source: ADR 0007.*
Tested by: `test/publicPaths.test.ts` › allows the metadata document path built from the shared constant · does NOT widen the bypass to a sibling well-known path
Tested by: `test/auth/staticPublicPathsClosedSet.test.ts` › holds exactly one entry per core-owned exemption, and no others
Tested by: `test/mcpOAuth.test.ts` › refuses a loopback metadata URL without ever fetching it · refuses an RFC1918 metadata URL · refuses a link-local (cloud metadata service) URL · refuses a non-https metadata URL · answers 501 with an actionable message when FLOW_PUBLIC_BASE_URL is unset · redacts code and code_verifier from a query string or form body · redactedErrorText never leaks the refresh token from a thrown Error · redacts a bearer token echoed in an error · redacts token fields in a JSON error body we did not mint · redacts an exact secret value wherever it appears
Tested by: `test/ssrfGuard.test.ts` › refuses literal internal / loopback / metadata hosts
Tested by: none for "tokens are stored as vault refs only"

<a id="aut-55"></a>**AUT-55** — The API-key usage log, like the keys, lives in the `@idaria/channel-api` plugin's own vault
namespace (one fixed vault key, at most 200 entries), never in a database table; the plugin declares
`secrets.runtime_write`. Accepted: no SQL over keys or usage.
*Source: ADR 0141.*
Tested by: none
