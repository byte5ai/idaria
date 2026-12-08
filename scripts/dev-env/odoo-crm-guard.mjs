// Host guard of the sales scenario (orchestrator decision R1): the CRM
// connection of integration-odoo is the only one the sales scenario may let
// write, and it may only point at a local test Odoo. A run aborts when the CRM
// host is the host of the main Odoo connection (dev.env: IDARIA_DEV_ODOO_URL,
// the production Odoo, read-only) or is not local. `write_hosts` of the plugin
// is then set to exactly this one host. Pure functions, no I/O: see
// odoo-crm-guard.test.mjs.
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LOCAL_HOSTS = new Set(['localhost', 'host.docker.internal']);
const CRM_ENV_PREFIX = 'IDARIA_DEV_ODOO_CRM_';
const CRM_ENV_FILE = 'odoo-crm-test.env';

/** Lower-case host name of an http(s) URL without a trailing dot, or null. */
export function hostOf(value) {
  let url;
  try {
    url = new URL(String(value ?? '').trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return host || null;
}

function isLoopbackIp(host) {
  return host === '[::1]' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host);
}

// A name without a dot is not a DNS name: inside the compose network it can
// only be a service of that network.
function isServiceName(host) {
  return /^[a-z0-9][a-z0-9_-]*$/.test(host);
}

/** True for localhost, loopback, host.docker.internal and compose service names. */
export function isLocalHost(host) {
  return Boolean(host) && (LOCAL_HOSTS.has(host) || isLoopbackIp(host) || isServiceName(host));
}

/**
 * @param {{ crmUrl?: string, mainUrl?: string }} urls
 * @returns {{ ok: true, host: string } | { ok: false, reason: string }}
 */
export function checkCrmHost({ crmUrl, mainUrl }) {
  const host = hostOf(crmUrl);
  if (!host) return { ok: false, reason: `${CRM_ENV_PREFIX}URL is not an http(s) URL` };
  if (!isLocalHost(host)) {
    return { ok: false, reason: `CRM host "${host}" is not local (allowed: localhost, 127.x, host.docker.internal, compose service names)` };
  }
  const mainHost = mainUrl ? hostOf(mainUrl) : null;
  if (mainUrl && !mainHost) return { ok: false, reason: 'IDARIA_DEV_ODOO_URL is set but not an http(s) URL; the guard cannot tell the hosts apart' };
  if (mainHost && mainHost === host) {
    return { ok: false, reason: `CRM host "${host}" equals the host of the main Odoo connection (IDARIA_DEV_ODOO_URL)` };
  }
  return { ok: true, host };
}

/** Parses KEY=VALUE lines of the CRM test env file; only IDARIA_DEV_ODOO_CRM_* keys, quotes stripped. */
export function parseCrmEnv(text) {
  const values = {};
  for (const line of String(text).split('\n')) {
    const match = /^\s*(IDARIA_DEV_ODOO_CRM_[A-Z_]+)=(.*)$/.exec(line);
    if (!match) continue;
    values[match[1]] = match[2].trim().replace(/^"(.*)"$/, '$1').replace(/^'(.*)'$/, '$1');
  }
  return values;
}

/**
 * Reads IDARIA_DEV_ODOO_CRM_* from the environment; keys the environment does
 * not set come from ${IDARIA_DEV_HOME}/odoo-crm-test.env. Values are never logged.
 */
export function crmSettings(env = process.env) {
  let fromFile = {};
  const home = env.IDARIA_DEV_HOME?.trim() || join(homedir(), '.idaria-dev');
  try {
    fromFile = parseCrmEnv(readFileSync(join(home, CRM_ENV_FILE), 'utf8'));
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const read = (name) => (env[`${CRM_ENV_PREFIX}${name}`]?.trim() || fromFile[`${CRM_ENV_PREFIX}${name}`] || '').trim();
  return { url: read('URL'), db: read('DB'), login: read('LOGIN'), apiKey: read('API_KEY'), file: join(home, CRM_ENV_FILE) };
}

/** Names of the required settings that are empty. */
export function missingCrmSettings(settings) {
  return [['URL', 'url'], ['DB', 'db'], ['LOGIN', 'login'], ['API_KEY', 'apiKey']]
    .filter(([, key]) => !settings[key])
    .map(([name]) => `${CRM_ENV_PREFIX}${name}`);
}

/** `0.9.0` ≥ `0.9.0`: compares MAJOR.MINOR.PATCH, ignoring any pre-release suffix. */
export function versionAtLeast(version, minimum) {
  const parts = (v) => String(v ?? '').split(/[-+]/)[0].split('.').map((n) => Number.parseInt(n, 10));
  const have = parts(version);
  const need = parts(minimum);
  if (have.some(Number.isNaN)) return false;
  for (let i = 0; i < 3; i += 1) {
    const a = have[i] ?? 0;
    const b = need[i] ?? 0;
    if (a !== b) return a > b;
  }
  return true;
}
