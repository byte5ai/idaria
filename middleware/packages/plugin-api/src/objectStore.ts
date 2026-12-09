/**
 * Object-store contract of the `tigrisStore` service (ADR 0405 decision 2).
 *
 * The kernel publishes its attachment store as the service `tigrisStore`: the
 * S3 wrapper of `@idaria/diagrams` (Tigris, SeaweedFS) when a bucket is
 * configured, otherwise the local-directory store, whose misses look like an
 * S3 404. Plugins that resolve it (`ctx.services.get<TigrisStore>('tigrisStore')`)
 * and map its errors used to import both symbols from `@idaria/diagrams`, a
 * kernel package that is not on npm. They live here now; `@idaria/diagrams`
 * re-exports them, so its own callers are unchanged.
 */

import type { Readable } from 'node:stream';

/** The service key of the object store (`tigrisStore@1`). */
export const TIGRIS_STORE_SERVICE_NAME = 'tigrisStore';

/**
 * Four operations: exists/put/stream/delete. The proxy route streams bytes
 * from `getStream`; a caller uses `exists` to short-circuit re-uploads and
 * `put` to store a fresh object. `delete` is called by the kernel's
 * generated-object release (ADR-0187, #1986) once nothing references the key.
 *
 * ADR 0446 — a plugin gets the store bound to its own key space: the kernel
 * names a key prefix per plugin ({@link TigrisStore.keyPrefix}). Keys stay
 * complete keys; a key outside the caller's space reads as missing (`exists`
 * answers `false`, `getStream` fails as {@link isNotFound}) and a write to it
 * (`put`, `delete`) is refused with a `PluginServiceRefusedError`.
 */
export interface TigrisStore {
  /**
   * ADR 0446 — the key prefix of the calling plugin's key space, ending in
   * `/`: every key the plugin stores starts with it. Set by the kernel on the
   * store a plugin gets (from kernel 1.139.0 on); absent on the kernel's own
   * store and on older kernels. Read-only.
   */
  readonly keyPrefix?: string;
  exists(key: string): Promise<boolean>;
  put(key: string, body: Buffer, contentType?: string): Promise<void>;
  getStream(key: string): Promise<{ stream: Readable; contentType: string | undefined; contentLength: number | undefined }>;
  /** Remove one object. A missing object is not an error (S3 semantics).
   *  Optional: a store without it keeps generated files (lifecycle rule only). */
  delete?(key: string): Promise<void>;
}

interface AwsErrorLike {
  $metadata?: { httpStatusCode?: number };
  name?: string;
  Code?: string;
}

/**
 * Distinguish "object not here" from real infrastructure errors thrown by a
 * {@link TigrisStore} (S3 404, `NotFound`, `NoSuchKey`).
 */
export function isNotFound(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as AwsErrorLike;
  if (e.$metadata?.httpStatusCode === 404) return true;
  if (e.name === 'NotFound' || e.name === 'NoSuchKey') return true;
  if (e.Code === 'NoSuchKey' || e.Code === 'NotFound') return true;
  return false;
}
