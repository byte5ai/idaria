/**
 * The tenant's delegated Teams sign-in, driven from the admin UI
 * (byte5ai/idaria#924).
 *
 * ONE FLOW AT A TIME, HELD IN THIS PROCESS. `startDelegatedSignIn` returns a
 * `flowHandle` that CARRIES the OAuth `device_code`. Anyone holding it for the
 * flow's lifetime can complete the sign-in against Microsoft themselves, which
 * makes it exactly as sensitive as the token it becomes. So it never leaves
 * this process:
 *
 *   * `start()` keeps the handle here and returns only what a human has to
 *     read — the user code, the verification URL, the expiry, the poll
 *     interval and the admin-consent URL.
 *   * `poll()` takes NO handle from the caller. It uses the one it is holding.
 *     The browser therefore has nothing to leak, nothing to replay and nothing
 *     to put in a URL bar.
 *
 * WHY IN MEMORY AND NOT IN THE VAULT. The handle is worthless after roughly
 * fifteen minutes, and a restart mid-flow is an event the administrator can see and
 * answer with one click ("start sign-in" again). Persisting a live device code
 * would create a durable copy of a credential to buy a convenience nobody
 * asked for. The TOKENS that come out of the flow are persisted — that is the
 * whole point — and they go to the vault, not here.
 *
 * SINGLE PENDING FLOW, DELIBERATELY. The sign-in is tenant-wide: two administrators
 * starting one concurrently want the same outcome, and a second `start()`
 * replaces the first rather than racing it. That also bounds this map at one
 * entry, so there is no expiry sweep to get wrong.
 *
 * NOTHING HERE LOGS A SECRET. Every log line and every returned error goes
 * through `redactDelegated`; the flow handle and both tokens are named in
 * `DELEGATED_SECRET_KEYS`.
 */

import {
  adminConsentUrlOf,
  delegatedSignOutOf,
  redactDelegated,
  supportsDelegatedCatalogUpload,
  type DelegatedForgetResult,
  type DelegatedTokenSet,
  type DeviceCodeStart,
  type TeamsDelegatedProvisionerMethods,
} from '../platform/teamsDelegatedSignIn.js';
import type {
  DelegatedSignInPresence,
} from '../platform/teamsDelegatedTokenStore.js';

// ---------------------------------------------------------------------------
// Ports
// ---------------------------------------------------------------------------

/** Structural subset of the accessor — only the delegated half is needed. */
export type DelegatedProvisionerPort = Partial<TeamsDelegatedProvisionerMethods>;

/**
 * What {@link TeamsDelegatedSignInService.signOut} answers (ADR-0403). No
 * field carries a secret.
 */
export interface DelegatedSignOutResult {
  /** The kernel's stored token set is gone. Always true. */
  readonly cleared: true;
  /** Nothing changed at Microsoft: the tenant's consent for the publisher
   *  app is still granted and is withdrawn by hand in the Entra portal. */
  readonly tenantGrant: 'unchanged';
  /** Where an administrator withdraws that consent, when the connector named
   *  it as an absolute `https:` URL. */
  readonly adminConsentUrl?: string;
  /** The connector's own answer, validated; `null` when it was not asked
   *  (nobody signed in, no connector, or no sign-out method) or failed. */
  readonly remote: DelegatedForgetResult | null;
}

/** Structural subset of `TeamsDelegatedTokenStore` (platform/teamsDelegatedTokenStore). */
export interface DelegatedTokenCustody {
  read(): Promise<DelegatedTokenSet | undefined>;
  write(tokens: DelegatedTokenSet): Promise<void>;
  clear(): Promise<void>;
  describe(): Promise<DelegatedSignInPresence>;
}

export interface TeamsDelegatedSignInServiceOptions {
  readonly tokens: DelegatedTokenCustody;
  /** Resolves the live accessor, or `undefined` when no connector is active. */
  readonly getProvisioner: () => DelegatedProvisionerPort | undefined;
  readonly now?: () => Date;
  readonly log?: (msg: string) => void;
}

// ---------------------------------------------------------------------------
// Public shapes — none of them carries a secret
// ---------------------------------------------------------------------------

/** What the browser is given when a flow starts. NO `flowHandle`. */
export interface DeviceCodePublicStart {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly expiresAt: string;
  readonly intervalSeconds: number;
  readonly scopes: readonly string[];
  /**
   * Shown NEXT TO the code, before anything fails. An admin whose sign-in page
   * demands consent first and who has not been given this URL is stuck with no
   * way forward — which is the dead end this field exists to prevent.
   */
  readonly adminConsentUrl: string;
}

export type DeviceCodePublicPoll =
  | { readonly status: 'pending'; readonly retryAfterSeconds: number }
  | { readonly status: 'succeeded'; readonly signIn: DelegatedSignInPresence }
  | { readonly status: 'expired'; readonly reason?: string }
  /**
   * NOT "the admin clicked cancel". Microsoft returns the same verdict when
   * Conditional Access, a device-compliance policy or an authentication-method
   * requirement blocks the flow. The `reason` is what tells the two apart, so
   * it is carried through and the UI is required to show it rather than
   * narrating an intent nobody expressed.
   */
  | { readonly status: 'declined'; readonly reason?: string }
  /** No flow is pending in this process — start one (or a restart lost it). */
  | { readonly status: 'no_flow' };

/** Why an operation could not run. Codes, never prose. */
export type DelegatedSignInFailureCode =
  | 'teams_provisioner_unavailable'
  | 'delegated_sign_in_unsupported'
  | 'device_code_flow_failed';

/**
 * Why the sign-in cannot be offered: no connector publishes the provisioner,
 * or the installed one predates the delegated sign-in. The two need different
 * next steps (install vs. upgrade), so they are never folded into one flag.
 */
export type DelegatedSignInUnsupportedReason = Extract<
  DelegatedSignInFailureCode,
  'teams_provisioner_unavailable' | 'delegated_sign_in_unsupported'
>;

const UNSUPPORTED_MESSAGES: Record<DelegatedSignInUnsupportedReason, string> = {
  teams_provisioner_unavailable:
    'teamsProvisioner@1 is not installed — install and activate the M365 connector plugin before signing in.',
  delegated_sign_in_unsupported:
    'the installed M365 connector does not publish the delegated Teams sign-in — upgrade it to 0.6.0 or newer.',
};

export class DelegatedSignInUnavailableError extends Error {
  constructor(
    public readonly code: DelegatedSignInFailureCode,
    message: string,
  ) {
    super(message);
    this.name = 'DelegatedSignInUnavailableError';
  }
}

interface PendingFlow {
  /** SECRET-GRADE. Never returned, never logged. */
  readonly flowHandle: string;
  readonly startedAt: Date;
  readonly expiresAt: string;
  readonly public: DeviceCodePublicStart;
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export class TeamsDelegatedSignInService {
  private readonly tokens: DelegatedTokenCustody;
  private readonly getProvisioner: () => DelegatedProvisionerPort | undefined;
  private readonly now: () => Date;
  private readonly log: (msg: string) => void;
  private pending: PendingFlow | undefined;

  constructor(opts: TeamsDelegatedSignInServiceOptions) {
    this.tokens = opts.tokens;
    this.getProvisioner = opts.getProvisioner;
    this.now = opts.now ?? (() => new Date());
    this.log = opts.log ?? ((m) => console.log(m));
  }

  /** Is the delegated half available RIGHT NOW? Resolved per call, never
   *  cached: the connector can be installed or upgraded while we run. */
  supported(): boolean {
    return this.unsupportedReason() === null;
  }

  /** Why the delegated half is missing right now, or `null` when it is available. */
  unsupportedReason(): DelegatedSignInUnsupportedReason | null {
    const provisioner = this.getProvisioner();
    if (provisioner === undefined) return 'teams_provisioner_unavailable';
    if (!supportsDelegatedCatalogUpload(provisioner)) return 'delegated_sign_in_unsupported';
    return null;
  }

  /**
   * The sign-in state the administrator screen renders, plus whether a device-code
   * flow is currently waiting for someone to type the code.
   */
  async status(): Promise<{
    readonly supported: boolean;
    readonly unsupportedReason: DelegatedSignInUnsupportedReason | null;
    readonly signIn: DelegatedSignInPresence;
    readonly pending: DeviceCodePublicStart | null;
  }> {
    const flow = this.livePending();
    const unsupportedReason = this.unsupportedReason();
    return {
      supported: unsupportedReason === null,
      unsupportedReason,
      signIn: await this.tokens.describe(),
      pending: flow?.public ?? null,
    };
  }

  /**
   * Begin a device-code sign-in. Replaces any flow already pending — see the
   * module header on why that is the right answer for a tenant-wide action.
   */
  async start(input?: { readonly displayName?: string }): Promise<DeviceCodePublicStart> {
    const provisioner = this.requireDelegated();
    let started: DeviceCodeStart;
    try {
      started = await provisioner.startDelegatedSignIn(
        input?.displayName !== undefined ? { displayName: input.displayName } : {},
      );
    } catch (err) {
      throw this.flowFailure('start', err);
    }
    const publicView: DeviceCodePublicStart = {
      userCode: started.userCode,
      verificationUri: started.verificationUri,
      expiresAt: started.expiresAt,
      // A zero or missing interval would turn the UI poll into a hot loop.
      intervalSeconds:
        Number.isFinite(started.intervalSeconds) && started.intervalSeconds > 0
          ? Math.ceil(started.intervalSeconds)
          : DEFAULT_POLL_INTERVAL_SECONDS,
      scopes: started.scopes,
      adminConsentUrl: started.adminConsentUrl,
    };
    this.pending = {
      flowHandle: started.flowHandle,
      startedAt: this.now(),
      expiresAt: started.expiresAt,
      public: publicView,
    };
    // Deliberately no identifiers: the user code is a one-time credential for
    // the duration of the flow and has no business in a server log either.
    this.log('[teams-delegated] device-code sign-in started');
    return publicView;
  }

  /**
   * Poll the flow this service is holding. Takes no handle — that is the
   * point.
   *
   * A `succeeded` poll persists the tokens BEFORE it answers, so an administrator
   * who sees "signed in" is looking at a sign-in that survives a restart. The
   * flow is dropped on every terminal verdict; a `pending` one is kept.
   */
  async poll(): Promise<DeviceCodePublicPoll> {
    const flow = this.livePending();
    if (!flow) return { status: 'no_flow' };
    const provisioner = this.requireDelegated();
    let result;
    try {
      result = await provisioner.pollDelegatedSignIn({ flowHandle: flow.flowHandle });
    } catch (err) {
      this.pending = undefined;
      throw this.flowFailure('poll', err);
    }
    switch (result.status) {
      case 'pending':
        return {
          status: 'pending',
          retryAfterSeconds:
            Number.isFinite(result.retryAfterSeconds) && result.retryAfterSeconds > 0
              ? Math.ceil(result.retryAfterSeconds)
              : flow.public.intervalSeconds,
        };
      case 'succeeded': {
        this.pending = undefined;
        await this.tokens.write(result.tokens);
        this.log('[teams-delegated] device-code sign-in completed; token set stored');
        return { status: 'succeeded', signIn: await this.tokens.describe() };
      }
      case 'expired':
        this.pending = undefined;
        return {
          status: 'expired',
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        };
      case 'declined':
        this.pending = undefined;
        return {
          status: 'declined',
          ...(result.reason !== undefined ? { reason: result.reason } : {}),
        };
    }
  }

  /**
   * Refresh the stored access token without a human.
   *
   * Returns the refreshed presence, or `undefined` when nobody is signed in.
   * Used by the runner's recovery path for `DelegatedTokenExpiredError` with
   * `recoverableByRefresh` — a case the administrator should never be shown at all.
   */
  async refresh(): Promise<DelegatedSignInPresence | undefined> {
    const current = await this.tokens.read();
    if (current === undefined) return undefined;
    const provisioner = this.requireDelegated();
    const refreshed = await provisioner.refreshDelegatedToken({ tokens: current });
    await this.tokens.write(refreshed);
    return this.tokens.describe();
  }

  /**
   * Sign out: forget the stored token set (ADR-0403).
   *
   * Nothing is revoked at Microsoft. The connector's sign-out call is
   * synchronous and local — it tells us to discard what we hold and names
   * where the tenant's consent, which survives, can be withdrawn. The answer
   * says so in `tenantGrant: 'unchanged'`.
   *
   * The local clear happens EVEN IF the connector call throws or no connector
   * offers one. Keeping a credential the administrator was told is gone, because a
   * helper failed, would be the worse outcome; the connector's answer is
   * reported alongside as `remote`.
   */
  async signOut(): Promise<DelegatedSignOutResult> {
    const current = await this.tokens.read();
    this.pending = undefined;
    let remote: DelegatedForgetResult | null = null;
    const signOut = delegatedSignOutOf(this.getProvisioner());
    if (current !== undefined && signOut !== undefined) {
      try {
        remote = signOut({ tokens: current });
      } catch (err) {
        this.log(
          `[teams-delegated] connector sign-out call failed, clearing locally anyway: ${redactedMessage(err)}`,
        );
      }
    }
    await this.tokens.clear();
    const safe =
      remote === null || current === undefined ? null : publicForgetResult(remote, current);
    return {
      cleared: true,
      tenantGrant: 'unchanged',
      ...(safe?.adminConsentUrl !== undefined ? { adminConsentUrl: safe.adminConsentUrl } : {}),
      remote: safe,
    };
  }

  /** The pending flow, unless it has expired — an expired handle is dead
   *  weight and answering `no_flow` sends the administrator to the right button. */
  private livePending(): PendingFlow | undefined {
    const flow = this.pending;
    if (!flow) return undefined;
    const expiry = Date.parse(flow.expiresAt);
    if (Number.isFinite(expiry) && expiry <= this.now().getTime()) {
      this.pending = undefined;
      return undefined;
    }
    return flow;
  }

  private requireDelegated(): TeamsDelegatedProvisionerMethods {
    const reason = this.unsupportedReason();
    if (reason !== null) {
      throw new DelegatedSignInUnavailableError(reason, UNSUPPORTED_MESSAGES[reason]);
    }
    return this.getProvisioner() as TeamsDelegatedProvisionerMethods;
  }

  /** Wrap a connector failure as a typed, redacted service error. */
  private flowFailure(phase: 'start' | 'poll', err: unknown): Error {
    const message = redactedMessage(err);
    this.log(`[teams-delegated] device-code ${phase} failed: ${message}`);
    return new DelegatedSignInUnavailableError('device_code_flow_failed', message);
  }
}

/** Microsoft's own floor when the connector reports nothing usable. */
const DEFAULT_POLL_INTERVAL_SECONDS = 5;

/** One administrator-facing sentence; a longer `note` is cut, not rendered whole. */
const MAX_FORGET_NOTE_LENGTH = 1000;

/**
 * The connector's sign-out answer, rebuilt from the fields the contract names
 * (ADR-0403) before it goes to a browser. The value comes from another
 * package: an unknown `outcome` or extra keys are dropped rather than passed
 * on, and the consent URL survives only as an absolute `https:` URL with
 * `'discard-stored-tokens'` — it is rendered as a link. A `note` that quotes
 * either token of the set just handed over is dropped: it is free text from
 * another package and goes to a browser verbatim.
 */
function publicForgetResult(
  raw: DelegatedForgetResult,
  tokens: DelegatedTokenSet,
): DelegatedForgetResult | null {
  const value = raw as Partial<Record<keyof DelegatedForgetResult, unknown>> | null;
  if (value === null || typeof value !== 'object') return null;
  const outcome = value.outcome;
  if (outcome !== 'discard-stored-tokens' && outcome !== 'not-signed-in') return null;
  const adminConsentUrl =
    outcome === 'discard-stored-tokens' ? adminConsentUrlOf(value) : undefined;
  return {
    outcome,
    note: safeNote(value.note, tokens),
    ...(adminConsentUrl !== undefined ? { adminConsentUrl } : {}),
  };
}

function safeNote(note: unknown, tokens: DelegatedTokenSet): string {
  if (typeof note !== 'string') return '';
  const quotesSecret = [tokens.accessToken, tokens.refreshToken].some(
    (secret) => secret.length > 0 && note.includes(secret),
  );
  return quotesSecret ? '' : note.slice(0, MAX_FORGET_NOTE_LENGTH);
}

/**
 * An error's message with every secret-grade field stripped.
 *
 * The MESSAGE itself is connector prose and may name an OAuth error code —
 * that is wanted, it is what tells "Conditional Access blocked this" apart
 * from "the code expired". What must not travel is anything hanging off the
 * error object, which is why the object goes through `redactDelegated` and
 * only the message string comes out.
 */
function redactedMessage(err: unknown): string {
  if (!(err instanceof Error)) return String(redactDelegated(err));
  return err.message;
}
