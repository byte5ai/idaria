/**
 * #2574 (ADR 0425, D2) — the preview token of a plugin data purge.
 *
 * Stateless, unlike the in-process token of the memory purge (ADR-0120):
 * `v1.<expiresAtMs>.<inventory digest>.<mac>`, the MAC over the plugin id,
 * the expiry and the digest of the canonical inventory (selection included).
 * The digest travels in clear so a DELETE can tell a forged or stale token
 * (`plugin_data.preview_invalid`) from an inventory that changed since the
 * preview (`plugin_data.inventory_changed`).
 *
 * SIGNING KEY (R6): the session signing key (`resolveSessionSigningKey`,
 * the key that signs session JWTs), never used raw: the MAC key is
 * HMAC-SHA256(session signing key, "idaria/plugin-data-preview/v1"), the same
 * domain separation `auth/loginDeviceCookie.ts` uses for its sub-keys.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** How long a preview arms a delete — the memory purge's 10 minutes. */
export const PLUGIN_DATA_PREVIEW_TTL_MS = 10 * 60 * 1000;
const FORMAT = 'v1';
const KEY_LABEL = 'idaria/plugin-data-preview/v1';
const MAX_TOKEN_LENGTH = 256;
const DIGEST_RE = /^[A-Za-z0-9_-]{43}$/;
const EXPIRY_RE = /^\d{1,15}$/;

export type PreviewTokenCheck =
  | { readonly ok: true; readonly digest: string }
  | { readonly ok: false; readonly reason: 'malformed' | 'bad_signature' | 'expired' };

export interface PreviewTokens {
  issue(pluginId: string, digest: string): { token: string; expiresAt: number };
  verify(token: unknown, pluginId: string): PreviewTokenCheck;
}

function equal(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function createPluginDataPreviewTokens(
  sessionSigningKey: Uint8Array,
  now: () => number = Date.now,
): PreviewTokens {
  const key = createHmac('sha256', sessionSigningKey).update(KEY_LABEL).digest();
  const mac = (pluginId: string, expires: string, digest: string): string =>
    createHmac('sha256', key).update(`${FORMAT}\n${pluginId}\n${expires}\n${digest}`).digest('base64url');

  return {
    issue(pluginId, digest) {
      const expiresAt = now() + PLUGIN_DATA_PREVIEW_TTL_MS;
      const expires = String(expiresAt);
      return { token: `${FORMAT}.${expires}.${digest}.${mac(pluginId, expires, digest)}`, expiresAt };
    },
    verify(token, pluginId) {
      if (typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: 'malformed' };
      const parts = token.split('.');
      const [format, expires, digest, signature] = parts;
      if (
        parts.length !== 4 ||
        format !== FORMAT ||
        !expires ||
        !EXPIRY_RE.test(expires) ||
        !digest ||
        !DIGEST_RE.test(digest) ||
        !signature
      ) {
        return { ok: false, reason: 'malformed' };
      }
      if (!equal(signature, mac(pluginId, expires, digest))) return { ok: false, reason: 'bad_signature' };
      if (Number(expires) <= now()) return { ok: false, reason: 'expired' };
      return { ok: true, digest };
    },
  };
}
