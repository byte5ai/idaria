// ADR-0416 — `directoryPeople@1`: a plugin turns mail addresses it already
// holds into people of the kernel's directory (ADR-0300), without being able to
// list or search it. Reads `directory_people` and `directory_sync_state` only;
// no Graph call, no call to a channel plugin.
//
// Published per caller (ADR-0408): each plugin gets a frozen object with
// exactly `resolveByEmail` and `currentTurnPerson`, bound to its own id. The
// answer names a person by two ids and nothing else. The declaration
// (`permissions.directory.resolve: [email]`) is read on every call, so an
// update that drops it takes effect without a restart.

import {
  DIRECTORY_RESOLVE_MAX_EMAILS,
  perCallerService,
  type DirectoryEmailResolution,
  type DirectoryPeopleService,
  type DirectoryPersonRef,
  type DirectoryResolveResult,
  type DirectoryUnavailableCode,
  type DirectoryUnresolvedReason,
  type PerCallerFactory,
} from '@idaria/plugin-api';
import type { DirectorySourceKind } from '@idaria/channel-sdk';

import type { DirectoryPerson, DirectoryStore } from './directoryStore.js';
import { InMemoryDirectoryResolveQuota, readDailyLimit, type DirectoryResolveQuota } from './directoryResolveQuota.js';

/** What the facade reads of the store. */
export type DirectoryPeopleReader = Pick<DirectoryStore, 'findByAddresses' | 'getSyncState' | 'findActiveByObjectId'>;

export interface DirectoryPeopleServiceDeps {
  /** The store; `undefined` = no database, so no directory. */
  readonly store: () => DirectoryPeopleReader | undefined;
  /** The sources registered now (`DirectoryService.registeredSources`). */
  readonly sources: () => ReadonlyArray<{ readonly source: DirectorySourceKind; readonly tenantId: string }>;
  /** Whether the plugin's installed manifest declares `permissions.directory.resolve: [email]`. */
  readonly declaresResolve: (pluginId: string) => boolean;
  /**
   * The person key (AAD object id) of the directory person the current turn
   * answers, from the kernel's turn record (ADR-0409), never from the turn
   * scope a plugin can run code under. `undefined` outside a turn.
   */
  readonly turnPersonKey: () => string | undefined;
  /** Distinct addresses per plugin and UTC day (Postgres in the kernel). Default: in memory. */
  readonly quota?: DirectoryResolveQuota;
  /** The bound per plugin and day (instance setting `directory_resolve_daily_limit`). Default: 2000. */
  readonly dailyLimit?: () => Promise<number>;
  readonly now?: () => Date;
  readonly log?: (message: string) => void;
}

/** Longest address accepted (RFC 5321 path limit, as stored: 320). */
const MAX_ADDRESS_LENGTH = 320;
/** One `@`, no blanks, a dot in the domain. Deliberately loose: an exact
 *  match against the store decides, this only keeps junk out of the query. */
const ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The normalised form compared with the store, or `undefined` for no address. */
export function normaliseAddress(value: string): string | undefined {
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ADDRESS_LENGTH || !ADDRESS_RE.test(trimmed)) return undefined;
  return trimmed.toLowerCase();
}

const isUsable = (person: DirectoryPerson): boolean => person.status === 'active' && person.accountEnabled;

/** What a plugin learns of a person: two ids and the tenant, no attribute. */
const personRef = (person: DirectoryPerson): DirectoryPersonRef =>
  Object.freeze({ personId: person.id, tenantId: person.tenantId, objectId: person.externalId });

const sameAddress = (stored: string | null, address: string): boolean =>
  stored !== null && stored.trim().toLowerCase() === address;

/**
 * One answer per stated address, in order: mail first, the UPN only for an
 * address no person has as mail. Pure over the people `findByAddresses` read.
 */
export function resolveAddresses(
  emails: readonly string[],
  people: readonly DirectoryPerson[],
): DirectoryEmailResolution[] {
  return emails.map((email): DirectoryEmailResolution => {
    const address = normaliseAddress(email);
    if (address === undefined) return { outcome: 'unresolved', email, reason: 'invalid_email' };
    const byMail = people.filter((p) => sameAddress(p.mail, address));
    const matches = byMail.length > 0 ? byMail : people.filter((p) => sameAddress(p.upn, address));
    if (matches.length === 0) return { outcome: 'unresolved', email, reason: 'not_found' };
    const usable = matches.filter(isUsable);
    if (usable.length > 1) return { outcome: 'unresolved', email, reason: 'ambiguous' };
    const person = usable[0];
    if (person === undefined) return { outcome: 'unresolved', email, reason: 'inactive' };
    return {
      outcome: 'resolved',
      email,
      matchedOn: byMail.length > 0 ? 'mail' : 'upn',
      person: personRef(person),
    };
  });
}

const unavailable = (code: DirectoryUnavailableCode, message: string): DirectoryResolveResult =>
  Object.freeze({ outcome: 'unavailable', code, message });

/** The request read once into plain strings, or `undefined` when it is not one. */
function readRequest(emails: unknown): string[] | undefined {
  if (!Array.isArray(emails) || emails.length > DIRECTORY_RESOLVE_MAX_EMAILS) return undefined;
  const copy = Array.from(emails as unknown[]);
  return copy.every((e): e is string => typeof e === 'string') ? copy : undefined;
}

type SyncCoverage =
  | {
      readonly ok: true;
      readonly syncedAt: Date;
      readonly tenants: ReadonlyMap<DirectorySourceKind, string[]>;
      /** A run after the last completed one failed (e.g. consent withdrawn): the data may be stale. */
      readonly stale: boolean;
    }
  | { readonly ok: false; readonly code: DirectoryUnavailableCode; readonly message: string };

/**
 * The registered sources and the oldest completed sync among them. A source
 * that never completed makes the whole answer `never_synced`: its people would
 * otherwise read as `not_found`, which the directory cannot claim.
 */
async function syncCoverage(deps: DirectoryPeopleServiceDeps, store: DirectoryPeopleReader): Promise<SyncCoverage> {
  const sources = deps.sources();
  if (sources.length === 0) {
    return {
      ok: false,
      code: 'no_directory',
      message: 'No directory source is connected on this instance (the Teams channel contributes it).',
    };
  }
  const completed: Date[] = [];
  let stale = false;
  const tenants = new Map<DirectorySourceKind, string[]>();
  for (const { source, tenantId } of sources) {
    const state = await store.getSyncState(source, tenantId);
    if (!state?.lastCompletedAt) {
      const failed = state?.lastError ? ' Its last attempt failed; the directory page shows why.' : '';
      return { ok: false, code: 'never_synced', message: `The directory has not completed a sync yet.${failed}` };
    }
    completed.push(state.lastCompletedAt);
    // A completed run clears `last_error`; one that is set again came from a later, failed run.
    if (state.lastError) stale = true;
    tenants.set(source, [...(tenants.get(source) ?? []), tenantId]);
  }
  const syncedAt = new Date(Math.min(...completed.map((d) => d.getTime())));
  return { ok: true, syncedAt, tenants, stale };
}

function outcomeCounts(results: readonly DirectoryEmailResolution[]): string {
  const counts = new Map<string, number>();
  for (const r of results) {
    const key = r.outcome === 'resolved' ? `resolved_${r.matchedOn}` : (r.reason satisfies DirectoryUnresolvedReason);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].map(([k, n]) => `${k}=${String(n)}`).join(' ') || 'none';
}

/** Class and code of an error, never its message (a database error may quote values). */
function errorKind(err: unknown): string {
  if (!(err instanceof Error)) return typeof err;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' ? `${err.name} ${code}` : err.name;
}

/** The service for one calling plugin. Never throws for a named outcome. */
export function createDirectoryPeopleService(
  deps: DirectoryPeopleServiceDeps,
  pluginId: string,
  quota: DirectoryResolveQuota = deps.quota ?? new InMemoryDirectoryResolveQuota(),
): DirectoryPeopleService {
  const log = deps.log ?? ((m: string) => console.log(m));
  const now = deps.now ?? (() => new Date());
  const dailyLimit = deps.dailyLimit ?? (() => readDailyLimit(undefined, log));
  const refuse = (code: DirectoryUnavailableCode, message: string): DirectoryResolveResult => {
    log(`[directory] ${pluginId}: resolveByEmail unavailable (${code})`);
    return unavailable(code, message);
  };
  const resolveByEmail = async (emails: readonly string[]): Promise<DirectoryResolveResult> => {
    if (!deps.declaresResolve(pluginId)) {
      return refuse('not_declared', `Plugin ${pluginId} does not declare permissions.directory.resolve: [email] in its manifest.`);
    }
    const request = readRequest(emails);
    if (request === undefined) {
      return refuse(
        'invalid_request',
        `resolveByEmail takes an array of at most ${String(DIRECTORY_RESOLVE_MAX_EMAILS)} strings.`,
      );
    }
    const store = deps.store();
    if (!store) return refuse('no_directory', 'This instance has no directory: it runs without a database.');
    try {
      const coverage = await syncCoverage(deps, store);
      if (!coverage.ok) return refuse(coverage.code, coverage.message);
      if (coverage.stale) {
        log(
          `[directory] ${pluginId}: resolveByEmail answers from data synced ${coverage.syncedAt.toISOString()} — a later sync failed (see the directory page)`,
        );
      }
      const addresses = [...new Set(request.map(normaliseAddress).filter((a): a is string => a !== undefined))];
      const admission = await quota.admit(pluginId, addresses, await dailyLimit(), now());
      if (!admission.admitted) {
        log(
          `[directory] ${pluginId}: resolveByEmail refused — ${String(admission.requested)} new address(es) would pass the day's bound (${String(admission.used)}/${String(admission.limit)} used)`,
        );
        return unavailable(
          'quota_exceeded',
          `Plugin ${pluginId} has asked about ${String(admission.used)} distinct addresses today; at most ${String(admission.limit)} per day.`,
        );
      }
      const people: DirectoryPerson[] = [];
      try {
        for (const [source, tenantIds] of coverage.tenants) {
          people.push(...(await store.findByAddresses(source, tenantIds, addresses)));
        }
      } catch (err) {
        // A call that read nothing costs nothing of the day's bound.
        await admission.undo().catch(() => undefined);
        throw err;
      }
      const results = resolveAddresses(request, people);
      log(
        `[directory] ${pluginId}: resolveByEmail ${String(request.length)} address(es): ${outcomeCounts(results)}; distinct today ${String(admission.used)}/${String(admission.limit)}`,
      );
      return Object.freeze({
        outcome: 'answered',
        results: Object.freeze(results.map((r) => Object.freeze(r))),
        syncedAt: coverage.syncedAt.toISOString(),
      });
    } catch (err) {
      log(`[directory] ${pluginId}: resolveByEmail read failed (${errorKind(err)})`);
      return unavailable('failed', 'The directory could not be read. Try again later.');
    }
  };
  const currentTurnPerson = async (): Promise<DirectoryPersonRef | undefined> => {
    if (!deps.declaresResolve(pluginId)) return undefined;
    const key = deps.turnPersonKey();
    const store = deps.store();
    if (key === undefined || key === '' || !store) return undefined;
    try {
      const person = await store.findActiveByObjectId(key.toLowerCase());
      // Only a person of a source registered now: a tenant whose plugin is gone is not "the directory".
      const registered = deps
        .sources()
        .some((s) => s.source === person?.source && s.tenantId.toLowerCase() === person.tenantId.toLowerCase());
      return person && isUsable(person) && registered ? personRef(person) : undefined;
    } catch (err) {
      log(`[directory] ${pluginId}: currentTurnPerson read failed (${errorKind(err)})`);
      return undefined;
    }
  };
  return Object.freeze({
    resolveByEmail: (emails: readonly string[]) => resolveByEmail(emails),
    currentTurnPerson: () => currentTurnPerson(),
  });
}

/** `directoryPeople@1` as the registry publishes it: one facade per caller. */
export function directoryPeopleService(deps: DirectoryPeopleServiceDeps): PerCallerFactory<DirectoryPeopleService> {
  const quota = deps.quota ?? new InMemoryDirectoryResolveQuota();
  return perCallerService((caller) => createDirectoryPeopleService(deps, caller.pluginId, quota));
}
