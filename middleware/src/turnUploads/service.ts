// ADR-0415 — `turnUploads@1`, one facade per calling plugin (ADR-0408).
//
// Order of every answer:
//   1. `not_declared` when the plugin's installed manifest does not declare
//      `permissions.turn_uploads` (says nothing about any upload);
//   2. `not_found` unless the kernel's record of the open turn says it
//      answers a person in a channel, its agent holds the plugin, and the
//      store finds the upload within reach (`store.ts`, `READABLE`);
//   3. only then size and media type, so a size or type answer never reveals
//      that a foreign upload exists;
//   4. the first-read mark and the audit row are written before the bytes are
//      handed over: a read the audit cannot record is `unavailable`.
//
// The bytes go to the plugin's code, never into a tool result: that is the
// plugin's side of the rule (ADR-0415, checked in review).

import { createHash } from 'node:crypto';
import type { Readable } from 'node:stream';

import {
  isNotFound,
  TURN_UPLOAD_MAX_BYTES,
  type TigrisStore,
  type TurnUpload,
  type TurnUploadReadResult,
  type TurnUploadReleaseReason,
  type TurnUploadReleaseResult,
  type TurnUploadsService,
} from '@idaria/plugin-api';
import { noteUploadNameHandedOut } from '@idaria/orchestrator';

import type { TurnUploadsDeclaration } from './declaration.js';
import { canonicalMediaType, detectMediaType, SIGNATURE_MEDIA_TYPES } from './mediaSignature.js';
import type { ReachQuery, ReadableUploadRow, TurnUploadStore } from './store.js';

/** How long an upload a plugin read and did not release stays (ADR-0415). */
export const PLUGIN_READ_RETENTION_DAYS = 14;
/** Most uploads one `list()` answers. */
export const TURN_UPLOAD_LIST_LIMIT = 50;
const DAY_MS = 24 * 60 * 60_000;
const MINUTE_MS = 60_000;

/** The kernel's record of the turn a call runs in, as far as reach needs it. */
export interface UploadTurnReach {
  readonly agentSlug: string;
  readonly scopeKind: string;
  readonly scopeRef: string;
  readonly senderPrincipal: string;
  readonly turnKey: string;
  readonly messageId?: string;
  readonly channelConversationId?: string;
}

/** The two instance settings of ADR-0415, already validated. */
export interface TurnUploadSettings {
  /** `turn_upload_window_minutes`, 0..1440; 0 = no window. */
  readonly windowMinutes: number;
  /** `chat_upload_retention_days`, 1..365; `null` = unset (no limit). */
  readonly chatRetentionDays: number | null;
}

export interface TurnUploadsDeps {
  readonly store: () => TurnUploadStore | undefined;
  readonly objects: () => Pick<TigrisStore, 'getStream' | 'delete'> | undefined;
  /** `permissions.turn_uploads` of the INSTALLED manifest. */
  readonly declarationOf: (pluginId: string) => TurnUploadsDeclaration | null;
  /** The reach of the current call for `pluginId`, from the kernel's turn record; `undefined` = none. */
  readonly reachFor: (pluginId: string) => UploadTurnReach | undefined;
  /** ADR-0433 — what the current turn recorded for `upload_ingest`; `undefined` outside a turn. */
  readonly turnUploadIngest: () => 'on' | 'off' | undefined;
  /** The id of the LIVE agent with this slug (the kernel's registry), `undefined` = none. */
  readonly agentIdOf: (agentSlug: string) => string | undefined;
  readonly settings: () => Promise<TurnUploadSettings>;
  readonly now?: () => Date;
  readonly log: (line: string) => void;
}

/** The extension of a file name, for the audit (never the name itself). */
export function fileExtensionOf(fileName: string): string | undefined {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return undefined;
  const ext = fileName.slice(dot + 1).toLowerCase();
  return /^[a-z0-9]{1,10}$/.test(ext) ? ext : undefined;
}

/** Drain at most `limit` bytes; `undefined` when the stream holds more. */
async function drainCapped(stream: Readable, limit: number): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > limit) {
      stream.destroy();
      return undefined;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

/** `sizeBytes` is 0 when the channel stated no size and the bytes were not read yet. */
function toTurnUpload(row: ReadableUploadRow, sizeBytes?: number): TurnUpload {
  // ADR-0433 — the plugin now knows the name: on a turn that keeps uploads
  // from its model it joins the name net of the turn's tool results.
  noteUploadNameHandedOut(row.fileName);
  return Object.freeze({
    uploadId: row.uploadId,
    fileName: row.fileName,
    mediaType: row.mediaType,
    sizeBytes: sizeBytes ?? row.sizeBytes ?? 0,
    uploadedAt: row.boundAt.toISOString(),
    inCurrentTurn: row.inCurrentTurn,
    ...(row.replyToMessageId !== null ? { replyToMessageId: row.replyToMessageId } : {}),
  });
}

/**
 * The plugin declared the upload's stated type and the size the channel
 * stated (if any) fits its limit. `read` answers the two cases apart; `list`
 * and `release` treat an undeclared upload as absent.
 */
function declares(declaration: TurnUploadsDeclaration, row: ReadableUploadRow): boolean {
  const limit = Math.min(declaration.max_bytes, TURN_UPLOAD_MAX_BYTES);
  if (row.sizeBytes !== null && row.sizeBytes > limit) return false;
  return declaration.media_types.includes(canonicalMediaType(row.mediaType));
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Delete the object of a released binding and mark it deleted. An object the
 * store no longer has counts as deleted. A failure is logged and left for the
 * sweep (`object_deleted_at` stays unset). `true` when the object is gone.
 */
export async function deleteReleasedObject(
  store: Pick<TurnUploadStore, 'markObjectDeleted'>,
  objects: Pick<TigrisStore, 'delete'> | undefined,
  storageKey: string,
  log: (line: string) => void,
): Promise<boolean> {
  const remove = objects?.delete;
  if (remove === undefined) return false;
  try {
    await remove.call(objects, storageKey);
  } catch (err) {
    if (!isNotFound(err)) {
      log(`[turn-uploads] object delete failed after release (retried by the sweep): ${errorText(err)}`);
      return false;
    }
  }
  try {
    await store.markObjectDeleted(storageKey);
  } catch (err) {
    log(`[turn-uploads] object deleted, mark failed (the sweep deletes again): ${errorText(err)}`);
  }
  return true;
}

export function createTurnUploadsService(deps: TurnUploadsDeps, pluginId: string): TurnUploadsService {
  const now = deps.now ?? (() => new Date());

  const reachQuery = async (reach: UploadTurnReach & { readonly agentId: string }): Promise<ReachQuery> => {
    const settings = await deps.settings();
    const at = now().getTime();
    return {
      pluginId,
      agentSlug: reach.agentSlug,
      agentId: reach.agentId,
      scopeKind: reach.scopeKind,
      scopeRef: reach.scopeRef,
      senderPrincipal: reach.senderPrincipal,
      turnKey: reach.turnKey,
      ...(reach.messageId !== undefined ? { messageId: reach.messageId } : {}),
      ...(reach.channelConversationId !== undefined ? { channelConversationId: reach.channelConversationId } : {}),
      windowStart: settings.windowMinutes > 0 ? new Date(at - settings.windowMinutes * MINUTE_MS) : null,
      // A setting shorter than 14 days bounds what a plugin read too; the bound
      // cutoff covers that (every upload ends then).
      readRetentionCutoff: new Date(at - PLUGIN_READ_RETENTION_DAYS * DAY_MS),
      boundRetentionCutoff: settings.chatRetentionDays !== null ? new Date(at - settings.chatRetentionDays * DAY_MS) : null,
    };
  };

  /** Declared, in reach and with a store; otherwise the failure to answer. */
  const prepare = ():
    | { ok: true; store: TurnUploadStore; reach: UploadTurnReach & { readonly agentId: string }; declaration: TurnUploadsDeclaration }
    | { ok: false; reason: 'not_declared' | 'not_found' | 'unavailable' | 'model_ingest_on' } => {
    const declaration = deps.declarationOf(pluginId);
    if (declaration === null) return { ok: false, reason: 'not_declared' };
    // ADR-0433 — the plugin reads only in turns that keep uploads from the
    // model; decided with the value the turn recorded, before `not_found`.
    // Fail closed: a turn that recorded no decision does not count as `off`.
    if (declaration.requires_upload_ingest_off === true && deps.turnUploadIngest() !== 'off') {
      return { ok: false, reason: 'model_ingest_on' };
    }
    const reach = deps.reachFor(pluginId);
    if (reach === undefined) return { ok: false, reason: 'not_found' };
    // A turn of an agent the registry no longer serves (deleted) reaches nothing.
    const agentId = deps.agentIdOf(reach.agentSlug);
    if (agentId === undefined) return { ok: false, reason: 'not_found' };
    const store = deps.store();
    if (store === undefined) return { ok: false, reason: 'unavailable' };
    return { ok: true, store, reach: { ...reach, agentId }, declaration };
  };

  return Object.freeze({
    async list(): Promise<readonly TurnUpload[]> {
      const ready = prepare();
      if (!ready.ok) return [];
      try {
        const rows = await ready.store.listReadable(await reachQuery(ready.reach), TURN_UPLOAD_LIST_LIMIT);
        // Only types the plugin declared: it learns nothing of the others.
        return Object.freeze(rows.filter((row) => declares(ready.declaration, row)).map((row) => toTurnUpload(row)));
      } catch (err) {
        deps.log(`[turn-uploads] list failed for plugin '${pluginId}': ${errorText(err)}`);
        return [];
      }
    },

    async read(uploadId: string): Promise<TurnUploadReadResult> {
      const ready = prepare();
      if (!ready.ok) return ready;
      if (typeof uploadId !== 'string' || uploadId === '') return { ok: false, reason: 'not_found' };
      const { store, reach, declaration } = ready;
      let row: ReadableUploadRow | undefined;
      try {
        row = await store.findReadable(await reachQuery(reach), uploadId);
      } catch (err) {
        deps.log(`[turn-uploads] read lookup failed for plugin '${pluginId}': ${errorText(err)}`);
        return { ok: false, reason: 'unavailable' };
      }
      if (row === undefined) return { ok: false, reason: 'not_found' };

      const limit = Math.min(declaration.max_bytes, TURN_UPLOAD_MAX_BYTES);
      if (row.sizeBytes !== null && row.sizeBytes > limit) return { ok: false, reason: 'too_large' };
      const stated = canonicalMediaType(row.mediaType);
      if (!declaration.media_types.includes(stated)) return { ok: false, reason: 'media_type_not_declared' };

      const objects = deps.objects();
      if (objects === undefined) return { ok: false, reason: 'unavailable' };
      let bytes: Buffer | undefined;
      try {
        const { stream } = await objects.getStream(row.storageKey);
        bytes = await drainCapped(stream, limit);
      } catch (err) {
        if (isNotFound(err)) return { ok: false, reason: 'not_found' };
        deps.log(`[turn-uploads] object read failed for plugin '${pluginId}': ${errorText(err)}`);
        return { ok: false, reason: 'unavailable' };
      }
      if (bytes === undefined) return { ok: false, reason: 'too_large' };

      const detected = detectMediaType(bytes);
      if (detected !== undefined && detected !== stated) return { ok: false, reason: 'media_type_mismatch' };
      // A type the kernel knows a signature for must show it: an HTML page
      // stated as `application/pdf` is not passed on as a PDF.
      if (detected === undefined && (SIGNATURE_MEDIA_TYPES as readonly string[]).includes(stated)) {
        return { ok: false, reason: 'media_type_mismatch' };
      }

      const sha256 = createHash('sha256').update(bytes).digest('hex');
      try {
        await store.markFirstRead(row.uploadId);
        await store.audit({
          action: 'read',
          pluginId,
          agentSlug: reach.agentSlug,
          scopeKind: reach.scopeKind,
          scopeRef: reach.scopeRef,
          senderPrincipal: reach.senderPrincipal,
          uploadId: row.uploadId,
          sha256,
          sizeBytes: bytes.length,
          mediaType: stated,
          ...(fileExtensionOf(row.fileName) !== undefined ? { fileExtension: fileExtensionOf(row.fileName) } : {}),
        });
      } catch (err) {
        deps.log(`[turn-uploads] read audit failed for plugin '${pluginId}' (bytes withheld): ${errorText(err)}`);
        return { ok: false, reason: 'unavailable' };
      }
      return Object.freeze({
        ok: true as const,
        upload: toTurnUpload(row, bytes.length),
        bytes: new Uint8Array(bytes),
        ...(detected !== undefined ? { detectedMediaType: detected } : {}),
        sha256,
      });
    },

    async release(uploadId: string, reason: TurnUploadReleaseReason): Promise<TurnUploadReleaseResult> {
      const ready = prepare();
      if (!ready.ok) return ready;
      if (typeof uploadId !== 'string' || uploadId === '') return { ok: false, reason: 'not_found' };
      if (reason !== 'delivered' && reason !== 'discarded') return { ok: false, reason: 'not_found' };
      const { store, reach, declaration } = ready;
      let storageKey: string | undefined;
      let row: ReadableUploadRow | undefined;
      try {
        row = await store.findReadable(await reachQuery(reach), uploadId);
        // A plugin releases only what it may read: an undeclared type or a
        // size past its limit is `not_found`, as in `list`.
        if (row === undefined || !declares(declaration, row)) return { ok: false, reason: 'not_found' };
        storageKey = await store.release(row.uploadId, reason);
      } catch (err) {
        deps.log(`[turn-uploads] release failed for plugin '${pluginId}': ${errorText(err)}`);
        return { ok: false, reason: 'unavailable' };
      }
      if (storageKey === undefined) return { ok: false, reason: 'not_found' };
      // The binding is released either way (unreadable through every path).
      // A failed delete leaves `object_deleted_at` unset and the retention
      // sweep tries again; a store without `delete` keeps the object for its
      // own lifecycle rule.
      await deleteReleasedObject(store, deps.objects(), storageKey, deps.log);
      try {
        await store.audit({
          action: 'release',
          pluginId,
          agentSlug: reach.agentSlug,
          scopeKind: reach.scopeKind,
          scopeRef: reach.scopeRef,
          senderPrincipal: reach.senderPrincipal,
          uploadId: row.uploadId,
          ...(row.sizeBytes !== null ? { sizeBytes: row.sizeBytes } : {}),
          mediaType: canonicalMediaType(row.mediaType),
          ...(fileExtensionOf(row.fileName) !== undefined ? { fileExtension: fileExtensionOf(row.fileName) } : {}),
          reason,
        });
      } catch (err) {
        deps.log(`[turn-uploads] release audit failed for plugin '${pluginId}': ${errorText(err)}`);
      }
      return { ok: true };
    },
  });
}
