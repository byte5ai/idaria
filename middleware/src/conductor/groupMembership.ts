/**
 * Spec 2042 §5.3 (availability) — "is this person in this group?" for the
 * management layer's availability check, answered synchronously from a
 * snapshot of the Conductor's groups.
 *
 * The router decides before every turn and cannot await a directory, so the
 * members of every group are read into memory: every 30 s, and at once after a
 * group or assignment write of this process (`ConductorGroupStore.onChange`).
 * Members come from the Conductor's `GroupMemberRegistry`: the local
 * assignment table plus every member source the administrator activated.
 *
 * Fail closed:
 *  - a group whose lookup was partial (one source did not answer) has NO
 *    members in the snapshot: an availability entry `group:<key>` then admits
 *    nobody, never a guessed set;
 *  - a failed refresh keeps the last snapshot (a group that was complete stays
 *    as it was) — the alternative, dropping every group at once, would lock
 *    everyone out on one database hiccup;
 *  - before the first refresh nobody is in any group.
 *
 * Principals are compared in their canonical form (`user:<id>`, trim +
 * lowercase); a group key is matched as written (trim only), as the Conductor
 * stores it.
 */

import { canonicalizePrincipalRef, parsePrincipal, type AggregateMemberLookup } from '@idaria/channel-sdk';

export const GROUP_MEMBERSHIP_REFRESH_MS = 30_000;

/**
 * ADR 0424 — a membership answer that keeps "I do not know" apart from "no".
 * `unknown`: the snapshot has not loaded yet, or the group's last lookup was
 * partial (a member source did not answer). A caller that must explain a
 * refusal tells an outage from a policy by it; neither is ever a member.
 */
export type GroupMembershipAnswer = 'member' | 'not_member' | 'unknown';

export interface GroupMembershipDeps {
  /** Every group key the Conductor knows. */
  readonly listGroupKeys: () => Promise<readonly string[]>;
  /** The Conductor's member resolution (`GroupMemberRegistry.resolveMembers`). */
  readonly resolveMembers: (groupKey: string) => Promise<AggregateMemberLookup>;
  readonly intervalMs?: number;
  readonly log?: (message: string) => void;
}

export class GroupMembershipSnapshot {
  private members: ReadonlyMap<string, ReadonlySet<string>> = new Map();
  /** Groups whose last lookup was partial or failed (ADR 0130). */
  private incomplete: ReadonlySet<string> = new Set();
  private loaded = false;
  private markLoaded: () => void = () => undefined;
  /** ADR 0424 — settles once the first load has completed. */
  private readonly firstLoad = new Promise<void>((resolve) => {
    this.markLoaded = resolve;
  });
  private timer: ReturnType<typeof setInterval> | undefined;
  private running: Promise<void> | undefined;
  private again = false;

  constructor(private readonly deps: GroupMembershipDeps) {}

  /** The router's `GroupMembership`: is `principal` (`user:<id>`) in `groupKey`? */
  readonly inGroup = (principal: string, groupKey: string): boolean => {
    const parsed = parsePrincipal(principal);
    if (parsed?.kind !== 'user') return false;
    return this.members.get(groupKey.trim())?.has(parsed.userId) === true;
  };

  /** ADR 0424 — resolves once the snapshot has been loaded once, so a reader
   *  that treats "not loaded" as an outage can be installed after it. */
  whenLoaded(): Promise<void> {
    return this.firstLoad;
  }

  /**
   * ADR 0424 — the same question as {@link inGroup}, answering `unknown`
   * where the snapshot cannot say: before the first load and for a group
   * whose members were not read in full. Access scopes and availability ask
   * the same snapshot, so one person's membership means the same everywhere.
   */
  readonly membership = (principal: string, groupKey: string): GroupMembershipAnswer => {
    const key = groupKey.trim();
    if (!this.loaded || this.incomplete.has(key)) return 'unknown';
    const parsed = parsePrincipal(principal);
    if (parsed?.kind !== 'user') return 'not_member';
    return this.members.get(key)?.has(parsed.userId) === true ? 'member' : 'not_member';
  };

  /**
   * ADR 0424 — every group `principal` is in, the groups whose members were not
   * read in full (the person may hold one of them), and `partial` when the
   * snapshot has not loaded at all. A caller decides whether an incomplete
   * group matters to it: the audience floor only for a group it has grants or
   * denials for.
   */
  readonly groupsOf = (
    principal: string,
  ): { readonly groups: readonly string[]; readonly incomplete: readonly string[]; readonly partial: boolean } => {
    const parsed = parsePrincipal(principal);
    const partial = !this.loaded;
    const incomplete = [...this.incomplete].sort();
    if (parsed?.kind !== 'user') return { groups: [], incomplete, partial };
    const groups: string[] = [];
    for (const [key, members] of this.members) {
      if (members.has(parsed.userId)) groups.push(key);
    }
    return { groups: groups.sort(), incomplete, partial };
  };

  /**
   * Re-read every group. Calls while one runs coalesce into one more run after
   * it, so the last change is never missed and a burst costs two reads.
   */
  refresh(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = this.load().finally(() => {
      this.running = undefined;
      if (this.again) {
        this.again = false;
        void this.refresh();
      }
    });
    return this.running;
  }

  /** Start the periodic refresh (unref'd: it never keeps the process alive). */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.refresh(), this.deps.intervalMs ?? GROUP_MEMBERSHIP_REFRESH_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async load(): Promise<void> {
    let keys: readonly string[];
    try {
      keys = await this.deps.listGroupKeys();
    } catch (err) {
      this.deps.log?.(`[groups] membership refresh failed, keeping the last snapshot: ${String(err)}`);
      return;
    }
    const next = new Map<string, ReadonlySet<string>>();
    const incomplete = new Set<string>();
    for (const key of keys) {
      try {
        const lookup = await this.deps.resolveMembers(key);
        // Partial = not every source answered: nobody is a member.
        if (lookup.partial) {
          incomplete.add(key.trim());
          continue;
        }
        next.set(key.trim(), new Set(lookup.members.map((h) => canonicalizePrincipalRef('user', h))));
      } catch (err) {
        incomplete.add(key.trim());
        this.deps.log?.(`[groups] members of '${key}' could not be resolved; nobody is in it for now: ${String(err)}`);
      }
    }
    this.members = next;
    this.incomplete = incomplete;
    this.loaded = true;
    this.markLoaded();
  }
}
