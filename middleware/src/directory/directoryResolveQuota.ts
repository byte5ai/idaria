// ADR-0416 (security review of #2567, finding 9) — `directoryPeople@1` is an
// oracle: whoever may ask can test guessed addresses (`first.last@`) for an
// active colleague. A plugin may therefore ask about a bounded number of
// DISTINCT addresses per UTC day; asking again about one it already asked
// about costs nothing, so a workflow that polls the same people every hour is
// never limited by it.
//
// Process-local: a restart resets the day's count. The bound exists to make
// enumeration slow and visible in the log, not to be exact across restarts.
// Addresses are kept as SHA-256 hashes, never in clear.

import { createHash } from 'node:crypto';

/** Default bound of distinct addresses per plugin and UTC day (ADR-0416; `DIRECTORY_RESOLVE_DAILY_LIMIT`). */
export const DIRECTORY_RESOLVE_DAILY_DISTINCT_DEFAULT = 2000;

export type QuotaDecision =
  | {
      readonly admitted: true;
      readonly added: number;
      readonly used: number;
      readonly limit: number;
      /** Takes this call's new addresses back out of the day's count (a read that failed). */
      readonly undo: () => void;
    }
  | { readonly admitted: false; readonly requested: number; readonly used: number; readonly limit: number };

const hash = (address: string): string => createHash('sha256').update(address).digest('hex');

const utcDay = (at: Date): string => at.toISOString().slice(0, 10);

export class DirectoryResolveQuota {
  private readonly seen = new Map<string, { readonly day: string; readonly hashes: Set<string> }>();

  constructor(
    private readonly limit: number = DIRECTORY_RESOLVE_DAILY_DISTINCT_DEFAULT,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * Admit a call about `addresses` (normalised, deduplicated) for `pluginId`,
   * or refuse it whole when its new addresses would pass the day's bound. An
   * admitted call's new addresses count from now on.
   */
  admit(pluginId: string, addresses: readonly string[]): QuotaDecision {
    const day = utcDay(this.now());
    const current = this.seen.get(pluginId);
    const entry = current?.day === day ? current : { day, hashes: new Set<string>() };
    if (entry !== current) this.seen.set(pluginId, entry);
    const fresh = [...new Set(addresses.map(hash))].filter((h) => !entry.hashes.has(h));
    if (entry.hashes.size + fresh.length > this.limit) {
      return { admitted: false, requested: fresh.length, used: entry.hashes.size, limit: this.limit };
    }
    for (const h of fresh) entry.hashes.add(h);
    const undo = (): void => {
      for (const h of fresh) entry.hashes.delete(h);
    };
    return { admitted: true, added: fresh.length, used: entry.hashes.size, limit: this.limit, undo };
  }
}
