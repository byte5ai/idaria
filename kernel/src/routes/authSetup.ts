import { providerApiKeyVaultKey } from '@idaria/llm-provider';
import type { Request, RequestHandler, Response } from 'express';

import type { UserChatsPort } from '../auth/accountChats.js';
import { clientAddressFor, type ClientAddressPolicy } from '../auth/clientAddress.js';
import { credentialEpoch } from '../auth/loginDevices.js';
import {
  createLoginRateLimiter,
  DEFAULT_LOGIN_LIMITER_CONFIG,
  type LoginRateLimiter,
} from '../auth/loginRateLimiter.js';
import { hashPassword } from '../auth/passwordHasher.js';
import {
  describePasswordViolation,
  passwordLengthLimits,
  type PasswordPolicy,
} from '../auth/passwordPolicy.js';
import { isValidNewLoginEmail } from '../auth/loginEmail.js';
import { LOCAL_PROVIDER_ID } from '../auth/providers/LocalPasswordProvider.js';
import type { ProviderRegistry } from '../auth/providerRegistry.js';
import { setupTokenMatches } from '../auth/setupToken.js';
import {
  isLockTimeout,
  type FirstAdminResult,
  type UserRecord,
  type UserStore,
} from '../auth/userStore.js';
import {
  encodeVerifiedRecord,
  keyFingerprint,
  providerVerifiedAtVaultKey,
  verifyProviderCredential,
} from '../platform/providerCredentialVerifier.js';
import { KERNEL_PROVIDER_CREDENTIAL_SCOPE } from '../platform/kernelProviderCredentials.js';
import { rebuildOrder } from '../platform/providerDependents.js';
import type { SecretVault } from '../secrets/vault.js';

/**
 * `POST /api/v1/auth/setup` — the one-shot first-user wizard — and the
 * predicate `GET /api/v1/auth/providers` reports as `setup_required`.
 *
 * The route sits under the public `/api/v1/auth/*` prefix because there is no
 * administrator yet. It authorises itself, in this order:
 *
 *   1. the administrator's setup token (when this boot has one) — BEFORE anything
 *      else, so a caller the administrator never authorised cannot make the server
 *      validate a body, run argon2, or wait on the `users` table lock;
 *   2. `resolveSetupState` — the SAME predicate `/providers` answers from, so
 *      discovery and handler can no longer disagree;
 *   3. `UserStore.createFirstAdmin` — the emptiness check and the INSERT as
 *      one transaction under a table lock, so concurrent requests produce
 *      exactly one admin.
 */

/** Why the wizard is, or is not, open right now. */
export type SetupState = 'available' | 'disabled_at_boot' | 'no_local_provider' | 'locked';

export interface SetupStateDeps {
  /** Boot-time verdict: the users table was empty, no env seed ran and the
   *  `local` provider was active. The wizard never opens on a boot where this
   *  is false — a table emptied or a `local` provider switched on later needs
   *  a restart to reopen it, because that boot loaded no setup token. */
  setupAllowed: boolean;
  registry: Pick<ProviderRegistry, 'get'>;
  userStore: Pick<UserStore, 'count'>;
}

/**
 * The single predicate behind `/providers.setup_required` and the `/setup`
 * handler's fast path.
 *
 * The COUNT runs before the boot flag is read. While users exist the answer is
 * `locked` ("setup already completed") whatever this boot decided, so an
 * install that is already set up keeps answering the way it always did: to a
 * provisioning script, to a replica that started after setup finished, and to
 * the wizard, which sends the browser to /login on that code.
 * `disabled_at_boot` is left for the cases a restart changes: the table is
 * empty now, but when this process started it was not, or `local` was not
 * active.
 */
export async function resolveSetupState(deps: SetupStateDeps): Promise<SetupState> {
  if (!deps.registry.get(LOCAL_PROVIDER_ID)) return 'no_local_provider';
  if ((await deps.userStore.count()) > 0) return 'locked';
  if (!deps.setupAllowed) return 'disabled_at_boot';
  return 'available';
}

export interface SetupRouteDeps extends SetupStateDeps {
  userStore: Pick<UserStore, 'count' | 'createFirstAdmin' | 'markLoginNow'>;
  /** The active password policy (ADR 0396). Required: a wizard without one
   *  would accept any password. */
  passwordPolicy: PasswordPolicy;
  /** The sign-in limiter's global argon2 capacity (§10m). The wizard's hash
   *  takes a slot like a login does, so parallel setup requests cannot run
   *  more argon2 at once than `AUTH_LOGIN_MAX_INFLIGHT` allows. */
  loginCapacity: Pick<LoginRateLimiter, 'acquireSlot'>;
  /** Who is asking, keyed like a sign-in (`AUTH_LOGIN_CLIENT_ADDRESS`,
   *  `AUTH_LOGIN_IPV6_PREFIX`): wrong setup tokens are braked per client. */
  clientAddress: ClientAddressPolicy;
  ipv6PrefixBits?: number;
  /** Administrator setup token; undefined = this boot has no token gate (no
   *  wizard at all). */
  setupToken?: string;
  /** OB-61 back-compat: seed an `anthropic_api_key` the caller supplied,
   *  into the kernel scope only (#2313). */
  vault?: SecretVault;
  reactivate?: (agentId: string) => Promise<void>;
  /** The LLM plugins reactivated after the seed; their scopes are not written. */
  anthropicKeyConsumers?: readonly string[];
  /** Mints the session cookie for the admin just created (the auth router
   *  owns session minting), and its device cookie under `epoch`: the
   *  credential epoch of the row and hash this request wrote (§10m). */
  signIn: (req: Request, res: Response, user: UserRecord, epoch: string) => Promise<void>;
  /** The deleted accounts' web chats (AUT-43). Absent: nothing to hide. */
  chats?: UserChatsPort;
  log?: (msg: string) => void;
}

interface SetupBody {
  setupToken: unknown;
  email: string;
  password: string;
  displayName: string;
  anthropicApiKey: string;
}

function readSetupBody(req: Request): SetupBody {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === 'string' ? v : '');
  return {
    setupToken: body['setup_token'],
    email: str(body['email']).trim(),
    password: str(body['password']),
    displayName: str(body['display_name']).trim(),
    anthropicApiKey: str(body['anthropic_api_key']).trim(),
  };
}

/** A saturated argon2 capacity frees a slot within the time of one hash. */
const BUSY_RETRY_AFTER_S = 1;

function refuse(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ code, message });
}

const STATE_REFUSALS: Record<Exclude<SetupState, 'available'>, { code: string; message: string }> = {
  disabled_at_boot: {
    code: 'auth.setup_disabled',
    message:
      'setup is not available on this server start — the wizard was closed when the kernel started; restart the kernel to reopen it',
  },
  no_local_provider: {
    code: 'auth.setup_no_local_provider',
    message:
      'setup wizard requires the "local" auth provider to be active in AUTH_PROVIDERS',
  },
  locked: { code: 'auth.setup_locked', message: 'setup already completed' },
};

function refuseState(res: Response, state: Exclude<SetupState, 'available'>): void {
  const { code, message } = STATE_REFUSALS[state];
  refuse(res, 410, code, message);
}

/**
 * OB-61: validate an administrator-supplied Anthropic key before any state is
 * persisted. Returns the verification timestamp for an accepted key (or
 * undefined when the ping was inconclusive), or `false` after it has answered
 * the request with a 400. The wizard UI stopped sending a key in S4; the
 * endpoint keeps accepting one for back-compat (#1090).
 */
async function checkAnthropicKey(
  res: Response,
  apiKey: string,
  log: (msg: string) => void,
): Promise<string | undefined | false> {
  if (!apiKey.startsWith('sk-ant-')) {
    refuse(
      res,
      400,
      'auth.setup_invalid_anthropic_key',
      'Anthropic API keys start with "sk-ant-". Double-check the value from console.anthropic.com.',
    );
    return false;
  }
  // Only an outright rejection blocks setup — a 5xx, a rate-limit or an
  // offline machine still lets the administrator through (OM-08: the ping's
  // result is recorded with the key).
  const verification = await verifyProviderCredential({
    providerId: 'anthropic',
    apiKey,
    wireFormat: 'anthropic',
    force: true,
  });
  if (verification.status === 'invalid') {
    refuse(
      res,
      400,
      'auth.setup_anthropic_key_rejected',
      verification.error ??
        'Anthropic rejected this API key (401/403). Verify the value at console.anthropic.com → API keys.',
    );
    return false;
  }
  if (verification.status !== 'verified') {
    log('[auth] /setup: anthropic key-ping inconclusive, accepting key anyway');
  }
  return verification.verifiedAt;
}

/**
 * OB-61: seed the validated key and reactivate the consumers. #2313
 * (ADR-0215): the key is written once, into the kernel scope the provider
 * pool reads; the consumers are rebuilt in capture order (the agent runtime
 * last, #1394). A failure is logged but never rolls back the admin — the
 * administrator must be able to sign in and re-seed on the LLM access page.
 * Returns whether the key was stored, so the response can say so (#3098).
 */
async function seedAnthropicKey(
  deps: SetupRouteDeps,
  apiKey: string,
  verifiedAt: string | undefined,
): Promise<boolean> {
  if (!deps.vault) return false;
  try {
    await deps.vault.setMany(KERNEL_PROVIDER_CREDENTIAL_SCOPE, {
      [providerApiKeyVaultKey('anthropic')]: apiKey,
      ...(verifiedAt !== undefined
        ? {
            [providerVerifiedAtVaultKey('anthropic')]: encodeVerifiedRecord(
              verifiedAt,
              keyFingerprint(apiKey),
            ),
          }
        : {}),
    });
  } catch (err) {
    console.error(
      '[auth] /setup: failed to seed anthropic_api_key into the kernel scope:',
      err instanceof Error ? err.message : err,
    );
    return false;
  }
  if (!deps.reactivate) return true;
  const consumers = deps.anthropicKeyConsumers ?? [];
  for (const agentId of rebuildOrder(consumers, (id) => consumers.includes(id))) {
    try {
      await deps.reactivate(agentId);
    } catch (err) {
      console.error(
        `[auth] /setup: failed to reactivate ${agentId} after the key seed:`,
        err instanceof Error ? err.message : err,
      );
    }
  }
  return true;
}

/**
 * The sign-in limiter's client and account layers for wrong setup tokens, one
 * pair per client (#3140). Its own instance without the global layer: the
 * compare is cheap and settles at once, and a shared per-minute budget would
 * let other clients' wrong tokens turn away a right one.
 */
function createSetupTokenLimiter(): LoginRateLimiter {
  return createLoginRateLimiter({
    ...DEFAULT_LOGIN_LIMITER_CONFIG,
    globalMaxInFlight: Number.MAX_SAFE_INTEGER,
    globalMaxPerMinute: Number.MAX_SAFE_INTEGER,
  });
}

export function createSetupHandler(deps: SetupRouteDeps): RequestHandler {
  const log = deps.log ?? ((m: string) => console.warn(m));
  const tokenLimiter = createSetupTokenLimiter();

  return async (req: Request, res: Response) => {
    const body = readSetupBody(req);

    // 1. Administrator authorisation. The body field is the only transport; a
    //    header copy would be a second spelling of the same credential with
    //    no caller that needs it. A client with too many wrong tokens waits
    //    before the compare, the right token included. The shared TCP peer is
    //    not braked: one sender would lock out every client behind the proxy.
    const client = clientAddressFor(req, deps.clientAddress, deps.ipv6PrefixBits);
    const admission =
      deps.setupToken === undefined || client.shared
        ? undefined
        : tokenLimiter.admit({ clientKey: client.key, clientKind: 'address', accountKey: 'setup' });
    if (admission && !admission.allowed) {
      if (admission.report) {
        log(`[auth] /setup refused: too many wrong setup tokens (client ${client.key})`);
      }
      res.set('Retry-After', String(admission.retryAfterS));
      res.status(429).json({
        code: 'auth.rate_limited',
        retry_after_s: admission.retryAfterS,
        message: 'too many wrong setup tokens — try again later',
      });
      return;
    }
    const tokenOk =
      deps.setupToken === undefined || setupTokenMatches(deps.setupToken, body.setupToken);
    if (admission) {
      if (tokenOk) admission.attempt.succeed();
      else admission.attempt.fail();
    }
    if (!tokenOk) {
      log(
        `[auth] /setup refused: missing or wrong setup token (peer ${req.socket.remoteAddress ?? 'unknown'})`,
      );
      refuse(
        res,
        403,
        'auth.setup_token_invalid',
        'a valid setup token is required — the kernel prints it to its log at start, or it is the value of ADMIN_SETUP_TOKEN',
      );
      return;
    }

    // 2. Fast path — the same predicate /providers reports.
    const state = await resolveSetupState(deps);
    if (state !== 'available') {
      refuseState(res, state);
      return;
    }

    if (!isValidNewLoginEmail(body.email)) {
      res.status(400).json({ code: 'auth.setup_invalid_email', message: 'enter a valid e-mail address' });
      return;
    }
    // The shared policy (ADR 0396), one code per reason. `too_long` matters
    // beyond strength: sign-in refuses anything longer, so storing it would
    // create an admin nobody can sign in as.
    const violation = deps.passwordPolicy.check(body.password, {
      email: body.email,
      displayName: body.displayName,
    });
    if (violation !== null) {
      res.status(400).json({
        code: `auth.setup_password_${violation}`,
        message: describePasswordViolation(violation, deps.passwordPolicy),
        ...passwordLengthLimits(deps.passwordPolicy),
      });
      return;
    }

    let anthropicVerifiedAt: string | undefined;
    if (body.anthropicApiKey.length > 0) {
      const checked = await checkAnthropicKey(res, body.anthropicApiKey, log);
      if (checked === false) return;
      anthropicVerifiedAt = checked;
    }

    // Hash OUTSIDE the lock: argon2 takes tens of milliseconds, the locked
    // section only a few. The hash holds a slot of the sign-in limiter's
    // global capacity, released whatever the hash does.
    const release = deps.loginCapacity.acquireSlot();
    if (!release) {
      res.set('Retry-After', String(BUSY_RETRY_AFTER_S));
      res.status(503).json({
        code: 'auth.busy',
        retry_after_s: BUSY_RETRY_AFTER_S,
        message: 'the server is busy verifying other sign-ins — try again in a moment',
      });
      return;
    }
    let passwordHash: string;
    try {
      passwordHash = await hashPassword(body.password);
    } finally {
      release();
    }

    // Chats still keyed to this address belong to a deleted account: hide
    // them before the admin exists (AUT-43). A failure creates nothing.
    const providerUserId = body.email.toLowerCase();
    if (deps.chats) {
      try {
        await deps.chats.retireChatsOf(providerUserId);
      } catch (err) {
        console.error(
          `[auth] /setup: hiding the chats of a deleted account with this address failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        res.status(500).json({
          code: 'auth.setup_chats_not_hidden',
          message: 'the chats of a deleted account with this address could not be hidden — try again',
        });
        return;
      }
    }

    // 3. The atomic create.
    let result: FirstAdminResult;
    try {
      result = await deps.userStore.createFirstAdmin({
        email: body.email,
        provider: LOCAL_PROVIDER_ID,
        providerUserId,
        passwordHash,
        displayName: body.displayName.length > 0 ? body.displayName : body.email,
        via: 'setup_wizard',
      });
    } catch (err) {
      if (isLockTimeout(err)) {
        refuse(
          res,
          409,
          'auth.setup_in_progress',
          'another setup request is being processed — try again in a moment',
        );
        return;
      }
      throw err;
    }
    if (result.outcome === 'not_empty') {
      // Another request (or an OIDC first sign-in) committed first.
      refuseState(res, 'locked');
      return;
    }
    const user = result.user;
    // #1092 — the moment the install was claimed, visible to an admin
    // tailing the log (the audit row is written in the same transaction).
    log(
      `[auth] setup: first admin created via the setup wizard (${user.email}, id=${user.id}, peer ${req.socket.remoteAddress ?? 'unknown'})`,
    );

    // Said in the response when a key was sent: a key that was not stored has
    // to be entered on the LLM access page (#3098).
    const anthropicKeyStored =
      body.anthropicApiKey.length > 0
        ? await seedAnthropicKey(deps, body.anthropicApiKey, anthropicVerifiedAt)
        : undefined;

    // Auto-login the freshly-created admin so the administrator lands inside the
    // UI without a second round-trip. Its device cookie is bound to the
    // password this request set, never to one read back later.
    await deps.signIn(req, res, user, credentialEpoch({ id: user.id, passwordHash }));
    void deps.userStore.markLoginNow(user.id).catch(() => undefined);

    res.json({
      ok: true,
      user: {
        id: user.id,
        email: user.email,
        display_name: user.displayName,
        role: user.role,
        provider: user.provider,
      },
      ...(anthropicKeyStored !== undefined ? { anthropic_key_stored: anthropicKeyStored } : {}),
    });
  };
}
