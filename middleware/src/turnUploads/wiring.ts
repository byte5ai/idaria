// ADR-0415 — publishes `turnUploads@1` as a per-caller facade (ADR-0408),
// reads the two instance settings, runs the retention sweep and serves the
// user purge (ADR-0186).
//
// The reach of a call comes from the kernel's record of the open agent turn
// (`currentAgentTurn()`, ADR-0409), never from the plugin-visible turn scope.
// The kernel's own code gets nothing: it holds no declaration.

import {
  TURN_UPLOADS_SERVICE_NAME,
  perCallerService,
  type TigrisStore,
  type TurnUploadsService,
} from '@idaria/plugin-api';
import {
  bindingForRawScope,
  conversationPrincipal,
  currentActingAgent,
  currentAgentTurn,
  currentUploadIngest,
} from '@idaria/orchestrator';

import { KERNEL_SERVICE_CALLER, type ServiceRegistry } from '../platform/serviceRegistry.js';
import {
  createTurnUploadsService,
  deleteReleasedObject,
  PLUGIN_READ_RETENTION_DAYS,
  type TurnUploadSettings,
  type TurnUploadsDeps,
  type UploadTurnReach,
} from './service.js';
import type { TurnUploadStore } from './store.js';

/** `platform_settings` keys of ADR-0415. */
export const SETTING_TURN_UPLOAD_WINDOW_MINUTES = 'turn_upload_window_minutes';
export const SETTING_CHAT_UPLOAD_RETENTION_DAYS = 'chat_upload_retention_days';
const WINDOW_MAX_MINUTES = 1440;
const RETENTION_MIN_DAYS = 1;
const RETENTION_MAX_DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;
/** How often the retention sweep runs. */
const SWEEP_INTERVAL_MS = 60 * 60_000;
/** Rows one sweep batch releases; a sweep runs batches until fewer come back. */
const SWEEP_BATCH = 200;
const SWEEP_MAX_BATCHES = 25;

interface SettingsReader {
  get<T>(key: string): Promise<T | null>;
}

const isWhole = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

/**
 * The settings in effect. An invalid value is logged and treated as unset:
 * no window, no general retention — today's behaviour, never a wider read.
 */
export async function readTurnUploadSettings(
  settings: SettingsReader | undefined,
  log: (line: string) => void,
): Promise<TurnUploadSettings> {
  if (!settings) return { windowMinutes: 0, chatRetentionDays: null };
  const [window, retention] = await Promise.all([
    settings.get<unknown>(SETTING_TURN_UPLOAD_WINDOW_MINUTES),
    settings.get<unknown>(SETTING_CHAT_UPLOAD_RETENTION_DAYS),
  ]);
  let windowMinutes = 0;
  if (window !== null && window !== undefined) {
    if (isWhole(window) && window >= 0 && window <= WINDOW_MAX_MINUTES) windowMinutes = window;
    else log(`[turn-uploads] platform setting ${SETTING_TURN_UPLOAD_WINDOW_MINUTES} must be 0..${String(WINDOW_MAX_MINUTES)} — no window applies`);
  }
  let chatRetentionDays: number | null = null;
  if (retention !== null && retention !== undefined) {
    if (isWhole(retention) && retention >= RETENTION_MIN_DAYS && retention <= RETENTION_MAX_DAYS) chatRetentionDays = retention;
    else log(`[turn-uploads] platform setting ${SETTING_CHAT_UPLOAD_RETENTION_DAYS} must be ${String(RETENTION_MIN_DAYS)}..${String(RETENTION_MAX_DAYS)} — unset`);
  }
  return { windowMinutes, chatRetentionDays };
}

/** How long {@link cachedTurnUploadSettings} keeps the settings it read. */
export const TURN_UPLOAD_SETTINGS_TTL_MS = 60_000;

/**
 * `read` cached for {@link TURN_UPLOAD_SETTINGS_TTL_MS}: the binding store asks
 * on every attachment read. A failed read is not cached.
 */
export function cachedTurnUploadSettings(
  read: () => Promise<TurnUploadSettings>,
  now: () => number = Date.now,
): () => Promise<TurnUploadSettings> {
  let cached: { readonly at: number; readonly value: Promise<TurnUploadSettings> } | undefined;
  return () => {
    const at = now();
    if (cached !== undefined && at - cached.at < TURN_UPLOAD_SETTINGS_TTL_MS) return cached.value;
    const value = read();
    const entry = { at, value };
    cached = entry;
    value.catch(() => {
      if (cached === entry) cached = undefined;
    });
    return value;
  };
}

/**
 * The reach of the current call for `pluginId`: an OPEN agent turn the kernel
 * opened for a person in a channel, whose agent holds the plugin, and no
 * kernel code acting for another agent inside it. Anything else: none.
 */
export function currentUploadTurnReach(pluginId: string): UploadTurnReach | undefined {
  const turn = currentAgentTurn();
  if (turn === undefined) return undefined;
  const acting = currentActingAgent();
  if (acting !== undefined && acting !== turn.grants) return undefined;
  const identity = turn.identity;
  const facts = identity?.uploadTurn;
  if (identity === undefined || facts === undefined) return undefined;
  if (!turn.grants.holdsPlugin(pluginId)) return undefined;
  const room = bindingForRawScope(facts.sessionScope);
  if (room === undefined) return undefined;
  return {
    agentSlug: identity.agentSlug,
    scopeKind: room.scopeKind,
    scopeRef: room.scopeRef,
    senderPrincipal: facts.senderPrincipal,
    turnKey: facts.turnKey,
    ...(facts.messageId !== undefined ? { messageId: facts.messageId } : {}),
    ...(facts.channelConversationId !== undefined ? { channelConversationId: facts.channelConversationId } : {}),
  };
}

/**
 * Reserve the name for the kernel: no plugin may provide, wrap or replace
 * `turnUploads@1` (one that did would see every other plugin's uploads).
 * Call before the plugins are activated.
 */
export function reserveTurnUploadsName(serviceRegistry: ServiceRegistry): void {
  serviceRegistry.decorateOnProvide(TURN_UPLOADS_SERVICE_NAME, (impl) => impl, { providers: [] });
}

export type TurnUploadsWiringDeps = Omit<TurnUploadsDeps, 'reachFor' | 'turnUploadIngest'>;

export function publishTurnUploadsService(input: {
  readonly serviceRegistry: ServiceRegistry;
  readonly deps: TurnUploadsWiringDeps;
}): void {
  const deps: TurnUploadsDeps = {
    ...input.deps,
    reachFor: currentUploadTurnReach,
    // ADR-0433 — the decision the turn recorded when its message arrived.
    turnUploadIngest: () => currentUploadIngest()?.ingest,
  };
  input.serviceRegistry.provide(
    TURN_UPLOADS_SERVICE_NAME,
    perCallerService(
      (caller): TurnUploadsService =>
        // The kernel holds no declaration: its caller id matches none.
        createTurnUploadsService(
          caller.pluginId === KERNEL_SERVICE_CALLER.pluginId
            ? { ...deps, declarationOf: () => null }
            : deps,
          caller.pluginId,
        ),
    ),
  );
}

export interface TurnUploadSweepDeps {
  readonly store: () => TurnUploadStore | undefined;
  readonly objects: () => Pick<TigrisStore, 'delete'> | undefined;
  readonly settings: () => Promise<TurnUploadSettings>;
  readonly log: (line: string) => void;
  readonly now?: () => Date;
}

/**
 * Release every live upload past a retention: 14 days after a plugin first
 * read it, and every upload `chat_upload_retention_days` after it was bound
 * when the administrator set that. Marks the binding released (unreadable for
 * every reader), deletes the object where the store can, and deletes again
 * the objects of released rows an earlier delete failed for. Never throws.
 */
export async function sweepTurnUploads(deps: TurnUploadSweepDeps): Promise<number> {
  const store = deps.store();
  if (!store) return 0;
  let released = 0;
  try {
    const settings = await deps.settings();
    const at = (deps.now ?? (() => new Date()))().getTime();
    const readCutoff = new Date(at - PLUGIN_READ_RETENTION_DAYS * DAY_MS);
    const boundCutoff = settings.chatRetentionDays !== null ? new Date(at - settings.chatRetentionDays * DAY_MS) : null;
    for (let batch = 0; batch < SWEEP_MAX_BATCHES; batch++) {
      const rows = await store.expired(readCutoff, boundCutoff, SWEEP_BATCH);
      for (const row of rows) {
        if (!(await store.releaseByKey(row.storageKey, 'retention'))) continue;
        released++;
        await deleteReleasedObject(store, deps.objects(), row.storageKey, deps.log);
        if (row.pluginRead && row.uploadId !== null && row.senderPrincipal !== null) {
          try {
            await store.audit({
              action: 'release',
              pluginId: KERNEL_SERVICE_CALLER.pluginId,
              scopeKind: row.scopeKind,
              scopeRef: row.scopeRef,
              senderPrincipal: row.senderPrincipal,
              uploadId: row.uploadId,
              reason: 'retention',
            });
          } catch (err) {
            deps.log(`[turn-uploads] retention: audit row failed (upload released): ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
      if (rows.length < SWEEP_BATCH) break;
    }
    // Released earlier, object still there (a delete failed): try again.
    if (deps.objects()?.delete !== undefined) {
      for (const key of await store.releasedWithObject(SWEEP_BATCH)) {
        await deleteReleasedObject(store, deps.objects(), key, deps.log);
      }
    }
    if (released > 0) deps.log(`[turn-uploads] retention: released ${String(released)} upload(s)`);
  } catch (err) {
    deps.log(`[turn-uploads] retention sweep failed (retried later): ${err instanceof Error ? err.message : String(err)}`);
  }
  return released;
}

/** Runs {@link sweepTurnUploads} now and every hour; returns the stop. */
export function startTurnUploadSweep(deps: TurnUploadSweepDeps): () => void {
  void sweepTurnUploads(deps);
  const timer = setInterval(() => void sweepTurnUploads(deps), SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/**
 * ADR-0186 — a person's uploads (binding rows, objects) and the audit rows
 * about them, reached through the person's channel identities: the binding
 * records the sender as `user:<channel user id>` (ADR-0032).
 */
export interface TurnUploadsOfUserInput {
  readonly idariaUserId: string;
  readonly listChannelUserIds: (idariaUserId: string) => Promise<readonly string[]>;
  readonly store: TurnUploadStore;
  readonly objects?: Pick<TigrisStore, 'delete'>;
  readonly log: (line: string) => void;
}

async function sendersOf(input: TurnUploadsOfUserInput): Promise<string[]> {
  const ids = await input.listChannelUserIds(input.idariaUserId);
  return [...new Set(ids.flatMap((id) => conversationPrincipal(id) ?? []))];
}

export async function countTurnUploadsOfUser(input: TurnUploadsOfUserInput): Promise<number> {
  return input.store.countForSenders(await sendersOf(input));
}

/**
 * Deletes the objects first, then the rows; returns the rows deleted. When an
 * object cannot be deleted the rows stay and the purge reports the layer as
 * failed: deleting the rows would orphan the object where no sweep finds it.
 */
export async function purgeTurnUploadsOfUser(input: TurnUploadsOfUserInput): Promise<number> {
  const senders = await sendersOf(input);
  if (senders.length === 0) return 0;
  let failed = 0;
  for (const key of await input.store.storageKeysOfSenders(senders)) {
    try {
      await input.objects?.delete?.(key);
    } catch (err) {
      failed++;
      input.log(`[turn-uploads] purge: object delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (failed > 0) throw new Error(`${String(failed)} upload object(s) could not be deleted; the rows are kept for a retry`);
  return input.store.deleteForSenders(senders);
}
