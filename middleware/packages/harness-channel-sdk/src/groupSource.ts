/**
 * #333 Phase 2 — group and attribute sources: "what is this Principal entitled to?"
 *
 * Phase 1 gave the platform a `Principal` — a typed answer to *who*. This is
 * the other half of the question `specs/575-scope-and-identity-foundation/spec.md`
 * §6 assigns to #333:
 *
 * > **#333 answers "who is this, and what are they entitled to?"**
 * > **#333 produces Principals. #575 consumes Principals and produces decisions.**
 *
 * So this file resolves **facts about a principal** — the groups an Entra group
 * membership or an Odoo HR record confers. It never decides whether those groups
 * permit anything. The audience floor, grants and per-recipient filtering are
 * #575's, and they consume what this returns.
 *
 * ## Shape borrowed from `ProviderRegistry`, and why the split matters MORE here
 *
 * `auth/providerRegistry.ts` separates a **catalog** (the superset an administrator
 * allowed via env) from the **active registry** (what the admin UI switched on),
 * so "a compromised admin can never enable a provider the administrator didn't
 * intend". A group source is strictly more dangerous than an auth provider: an
 * auth provider decides *whether you get in*, a group source decides *what you
 * are once inside*. Silently registering one is privilege escalation with no
 * login event to notice. The same two-tier gate is therefore mandatory here,
 * not decorative.
 *
 * ## The one property everything else hangs on: absence is a TYPE
 *
 * `groupsFor` never returns a bare array. An empty array and "the directory was
 * unreachable" are different facts, and collapsing them is an authorization bug
 * in whichever direction the caller happens to guess:
 *
 *  - Read as *"this user has no groups"*, an unreachable Entra tenant quietly
 *    strips every entitlement — a self-inflicted outage that looks like policy.
 *  - Read as *"unknown, so allow"*, it is a silent full grant.
 *
 * `GroupLookup` forces the caller to see the difference, and
 * {@link AggregateGroupLookup.partial} carries it through aggregation so a
 * consumer cannot accidentally treat a half-answered lookup as complete. This
 * is the same reasoning that made `ScopeId`'s `unscoped` and `Principal`'s
 * `undefined` types rather than values.
 */

import { canonicalizePrincipalRef, type Principal } from './principal.js';

/** Why a source could not answer. Never means "the principal has no groups". */
export type GroupLookupUnavailableCode =
  /** The backing directory/API failed, timed out, or refused the read. */
  | 'source_error'
  /** The source is registered but not configured enough to answer yet. */
  | 'not_configured'
  /** The source does not know this principal at all (no record, not an error). */
  | 'unknown_principal';

/**
 * One source's answer about one principal.
 *
 * `resolved` with an empty `groups` array is a real, trustworthy answer: the
 * source knows this principal and confers nothing. That is NOT the same as
 * `unavailable`.
 */
export type GroupLookup =
  | { readonly outcome: 'resolved'; readonly groups: readonly string[] }
  | {
      readonly outcome: 'unavailable';
      readonly code: GroupLookupUnavailableCode;
      /** Administrator-readable. Belongs in logs, never in an HTTP body. */
      readonly message: string;
    };

/**
 * A pluggable origin of group/attribute facts — Entra group membership, an Odoo
 * HR record, a local table.
 *
 * Mirrors `AuthProvider`: a stable `id` the registry keys on, a `displayName`
 * for administrator surfaces, and one async method. Implementations live outside
 * this package (`middleware/src`), so this file stays dependency-free and
 * importable from the agent runtime, the kernel and the middleware alike.
 */
export interface GroupSource {
  readonly id: string;
  readonly displayName: string;
  /**
   * Groups this source confers on `principal`.
   *
   * Implementations should **return** `unavailable` rather than throw, but the
   * registry defends against throwing anyway — a source that rejects must not
   * be able to take down a turn (see {@link GroupSourceRegistry.resolveGroups}).
   */
  groupsFor(principal: Principal): Promise<GroupLookup>;
}

/**
 * The combined answer across every active source.
 *
 * `partial` is the field that matters. It is `true` when at least one source
 * could not answer, which means `groups` is a LOWER BOUND and nothing may be
 * concluded from a group's absence. A consumer that ignores it will eventually
 * deny a legitimate action during a directory outage, or — worse — treat the
 * empty set as "no restrictions apply".
 */
export interface AggregateGroupLookup {
  /** Canonical, de-duplicated, sorted. Sorted so results are comparable. */
  readonly groups: readonly string[];
  /** True iff at least one active source failed to answer. */
  readonly partial: boolean;
  /** Per-source outcome, in registration order. For administrator diagnostics. */
  readonly bySource: readonly { readonly sourceId: string; readonly lookup: GroupLookup }[];
}

/**
 * The superset of sources the administrator allowed. Built once at boot from
 * configuration and immutable thereafter — the admin UI may only activate
 * something that already exists here.
 */
export class GroupSourceCatalog {
  private readonly sources = new Map<string, GroupSource>();

  add(source: GroupSource): void {
    if (this.sources.has(source.id)) {
      throw new Error(`group-source catalog id collision: ${source.id} already added`);
    }
    this.sources.set(source.id, source);
  }

  get(id: string): GroupSource | undefined {
    return this.sources.get(id);
  }

  has(id: string): boolean {
    return this.sources.has(id);
  }

  list(): GroupSource[] {
    return Array.from(this.sources.values());
  }
}

/**
 * The currently-active sources, in registration order.
 *
 * Activation goes through {@link GroupSourceRegistry.activate}, which takes the
 * catalog as its gate — there is deliberately no way to register an arbitrary
 * object. `register` exists for boot-time wiring and tests, where the caller
 * already holds the instance it intends to trust.
 */
export class GroupSourceRegistry {
  private readonly sources = new Map<string, GroupSource>();

  register(source: GroupSource): void {
    if (this.sources.has(source.id)) {
      throw new Error(`group-source id collision: ${source.id} already registered`);
    }
    this.sources.set(source.id, source);
  }

  /**
   * Activate a catalogued source by id. Returns false when the id is not in the
   * catalog — the administrator gate. Callers must treat `false` as "refused", never
   * retry by constructing the source themselves.
   */
  activate(catalog: GroupSourceCatalog, id: string): boolean {
    const source = catalog.get(id);
    if (!source) return false;
    if (this.sources.has(id)) return true;
    this.sources.set(id, source);
    return true;
  }

  unregister(id: string): boolean {
    return this.sources.delete(id);
  }

  has(id: string): boolean {
    return this.sources.has(id);
  }

  list(): GroupSource[] {
    return Array.from(this.sources.values());
  }

  size(): number {
    return this.sources.size;
  }

  /**
   * Ask every active source about `principal` and merge the answers.
   *
   * Three deliberate behaviours:
   *
   *  1. **A `group:` principal short-circuits.** Asking "what groups does this
   *     group have?" is a category error — a group is an indirection over
   *     members, not a subject with entitlements. Resolving it here would
   *     invite a source to invent an answer, and group nesting is a design
   *     decision #575 has not made. It resolves to no groups, with no source
   *     consulted, so the outcome is `resolved` and NOT `partial`: this is a
   *     complete answer, not a failed one.
   *  2. **Sources run concurrently.** They are independent network reads on a
   *     turn's hot path; serialising them would add every directory's latency
   *     together.
   *  3. **A throwing source becomes `unavailable`, never an exception.** One
   *     misbehaving directory must not fail the turn — but it must also not
   *     vanish, so it lands in `bySource` and sets `partial`.
   */
  async resolveGroups(principal: Principal): Promise<AggregateGroupLookup> {
    if (principal.kind === 'group') {
      return { groups: [], partial: false, bySource: [] };
    }

    const active = this.list();
    const bySource = await Promise.all(
      active.map(async (source) => ({
        sourceId: source.id,
        lookup: await safeGroupsFor(source, principal),
      })),
    );

    const groups = new Set<string>();
    let partial = false;
    for (const { lookup } of bySource) {
      if (lookup.outcome === 'unavailable') {
        partial = true;
        continue;
      }
      for (const group of lookup.groups) {
        // Canonicalized with the `group` rule — trim only. Lowercasing here
        // would stop matching the mixed-case keys `createGroup` writes verbatim
        // (see `principal.ts`), which is how a group silently stops resolving.
        const canonical = canonicalizePrincipalRef('group', group);
        if (canonical.length > 0) groups.add(canonical);
      }
    }

    return { groups: [...groups].sort(), partial, bySource };
  }
}

async function safeGroupsFor(source: GroupSource, principal: Principal): Promise<GroupLookup> {
  try {
    return await source.groupsFor(principal);
  } catch (err) {
    return {
      outcome: 'unavailable',
      code: 'source_error',
      message: `group source ${source.id} threw: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}
