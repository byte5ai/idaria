/**
 * Per-administrator GitHub-connection store, backed by the SecretVault.
 *
 * The administrator's GitHub OAuth access token is a server-only secret: it is
 * written here keyed by the administrator's account id (`users.id`, the
 * session's `uid`) and is NEVER returned to the browser. The web-ui only ever
 * learns `{ connected, login }`.
 *
 * Vault namespacing: the vault isolates by `agentId`; we use a single
 * fixed namespace and prefix every key with the account id so two
 * administrators on the same instance never read each other's tokens. Not the
 * `sub` (#3358): a local account's `sub` is its e-mail address, so an account
 * re-created under a deleted one's address inherited its connection. Keys
 * written under the `sub` before that are never read again.
 */

import type { SecretVault } from '../secrets/vault.js';

export const GITHUB_CONNECT_AGENT_ID = 'core:github-connect';

const FIELD_ACCESS_TOKEN = 'access_token';
const FIELD_LOGIN = 'login';
const FIELD_SCOPE = 'scope';

/** `uid:<users.id>/<field>`; the prefix keeps them apart from the old `<sub>/<field>` keys. */
function vaultKey(accountId: string, field: string): string {
  return `uid:${accountId}/${field}`;
}

const FIELDS = [FIELD_ACCESS_TOKEN, FIELD_LOGIN, FIELD_SCOPE];

export interface GithubConnection {
  connected: boolean;
  login?: string;
  scope?: string;
}

export async function getConnection(
  vault: SecretVault,
  accountId: string,
): Promise<GithubConnection> {
  const token = await vault.get(
    GITHUB_CONNECT_AGENT_ID,
    vaultKey(accountId, FIELD_ACCESS_TOKEN),
  );
  if (!token) return { connected: false };
  const login = await vault.get(
    GITHUB_CONNECT_AGENT_ID,
    vaultKey(accountId, FIELD_LOGIN),
  );
  const scope = await vault.get(
    GITHUB_CONNECT_AGENT_ID,
    vaultKey(accountId, FIELD_SCOPE),
  );
  return {
    connected: true,
    login: login || undefined,
    scope: scope || undefined,
  };
}

export async function getToken(
  vault: SecretVault,
  accountId: string,
): Promise<string | undefined> {
  return vault.get(GITHUB_CONNECT_AGENT_ID, vaultKey(accountId, FIELD_ACCESS_TOKEN));
}

export async function saveConnection(
  vault: SecretVault,
  accountId: string,
  input: { accessToken: string; login: string; scope: string },
): Promise<void> {
  await vault.set(
    GITHUB_CONNECT_AGENT_ID,
    vaultKey(accountId, FIELD_ACCESS_TOKEN),
    input.accessToken,
  );
  await vault.set(GITHUB_CONNECT_AGENT_ID, vaultKey(accountId, FIELD_LOGIN), input.login);
  await vault.set(GITHUB_CONNECT_AGENT_ID, vaultKey(accountId, FIELD_SCOPE), input.scope);
}

export async function clearConnection(
  vault: Pick<SecretVault, 'deleteKey'>,
  accountId: string,
): Promise<void> {
  for (const field of FIELDS) {
    await vault.deleteKey(GITHUB_CONNECT_AGENT_ID, vaultKey(accountId, field));
  }
}

/** Removes what a connection stored under the account's `sub` before #3358. */
export async function clearLegacyConnection(
  vault: Pick<SecretVault, 'deleteKey'>,
  sub: string,
): Promise<void> {
  for (const field of FIELDS) {
    await vault.deleteKey(GITHUB_CONNECT_AGENT_ID, `${sub}/${field}`);
  }
}
