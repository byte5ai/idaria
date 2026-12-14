/**
 * ADR-0395 — the per-minute request budget of `ctx.http`.
 *
 * A plugin declares the budget it needs in its manifest
 * (`permissions.network.rate_limit_per_minute`); the kernel caps it. The
 * declared value is a property of the package the administrator sees before
 * installing, not something a plugin raises at runtime.
 */

/** The budget of a plugin that declares none. */
export const DEFAULT_HTTP_RATE_LIMIT_PER_MINUTE = 60;

/** The most a manifest can ask for. A higher declaration is capped here. */
export const MAX_HTTP_RATE_LIMIT_PER_MINUTE = 600;

/**
 * The effective budget for a declared value, or `undefined` when the
 * declaration is absent or unusable (the caller then applies the default).
 * Only a positive integer counts; anything above the cap is the cap.
 */
export function resolveDeclaredHttpRateLimit(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return undefined;
  return Math.min(raw, MAX_HTTP_RATE_LIMIT_PER_MINUTE);
}
