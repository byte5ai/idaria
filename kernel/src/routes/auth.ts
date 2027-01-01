import { Router } from 'express';
import type { Request, Response } from 'express';

import type { UserChatsPort } from '../auth/accountChats.js';
import { createLoginDevices, usersTableEpochs } from '../auth/loginDevices.js';
import {
  isOidcProvider,
  type AuthSuccess,
  type VerifiedAccount,
} from '../auth/providers/AuthProvider.js';
import {
  LOCAL_PROVIDER_ID,
} from '../auth/providers/LocalPasswordProvider.js';
import {
  defaultPasswordPolicy,
  passwordLengthLimits,
  type PasswordPolicy,
} from '../auth/passwordPolicy.js';
import { ENTRA_PROVIDER_ID } from '../auth/providers/EntraProvider.js';
import type { ProviderRegistry } from '../auth/providerRegistry.js';
import {
  evaluateSessionToken,
  SESSION_COOKIE,
  sessionFailureStatus,
} from '../auth/requireAuth.js';
import {
  SESSION_WINDOW_S,
  setSessionCookie,
} from '../auth/sessionCookie.js';
import { requestIsSecure } from '../http/requestTrust.js';
import {
  signSession,
  verifySession,
  type SessionClaims,
  type VerifiedSession,
} from '../auth/sessionJwt.js';
import type { SessionRevocation } from '../auth/sessionRevocation.js';
import type { UserStore } from '../auth/userStore.js';
import { passesAllowList, type EmailWhitelist } from '../auth/whitelist.js';
import type { SecretVault } from '../secrets/vault.js';
import {
  endSessionsOnLogout,
  isCrossSiteRequest,
  UI_PREFS_COOKIE,
} from './authLogout.js';
import {
  createRenewHandler,
  renewableUntil,
  type SessionRenewalDeps,
} from './authRenew.js';
import {
  createPasswordLoginHandler,
  defaultLoginGuard,
  httpForAuthErrorCode,
  type LoginGuardDeps,
} from './authLogin.js';
import { createSetupHandler, resolveSetupState } from './authSetup.js';

interface AuthDeps {
  registry: ProviderRegistry;
  userStore: UserStore;
  signingKey: Uint8Array;
  /**
   * `ADMIN_ALLOWED_EMAILS`. The OIDC callback applies it to every provider
   * but `local` before it writes a `users` row or mints a session (#2653),
   * whatever the provider itself checked.
   */
  whitelist: Pick<EmailWhitelist, 'isAllowed'>;
  /** Public-facing base URL (scheme+host, no trailing slash). */
  publicBaseUrl: string;
  /** Where to send users after successful login if no ?return. */
  defaultReturnPath: string;
  /**
   * Set when this boot detected an empty users-table without env-seed
   * values. `/providers` and `/setup` read it through the same predicate
   * (`resolveSetupState` in ./authSetup.ts), which counts users first: while
   * any exist, both answer "setup already completed" whatever this flag says.
   * False only matters once the table is empty again — the wizard stays
   * closed for this boot and a restart re-evaluates it. `/setup` creates the
   * admin through the atomic `UserStore.createFirstAdmin`.
   */
  setupAllowed: boolean;
  /**
   * Administrator setup token `POST /setup` demands in its `setup_token` body
   * field, checked before anything else (`auth/setupToken.ts`), so before the
   * setup state too. Undefined = no token gate on this boot, which only a boot
   * without a wizard and without `ADMIN_SETUP_TOKEN` has. The value is read
   * once at boot and never dropped by the running process: a generated token
   * stays set after the first admin exists (only its stored row is deleted)
   * until the next restart, and a configured `ADMIN_SETUP_TOKEN` is set on
   * every boot. In both cases `/providers` reports `setup_token_required:
   * true` next to `setup_required: false`, and `/setup` without the token
   * answers 403 `auth.setup_token_invalid`. With it the answer is the setup
   * state's 410: `auth.setup_no_local_provider` when the local provider is
   * not active (checked first), else `auth.setup_locked` while users exist.
   * Optional so harnesses that never set up keep compiling.
   */
  setupToken?: string;
  /**
   * ADR 0424 §13 — the access scopes the signed-in account holds, listed in
   * `GET /me`. Convenience for the UI; the route check is the boundary.
   * Absent, or a throw: the field is left out.
   */
  accessScopesOf?: (session: SessionClaims) => Promise<readonly { plugin: string; scope: string; via: string }[]>;
  /**
   * Slice 1b-channel-web — optional adapter that resolves the just-
   * authenticated identity into a KG `User`-Cluster + `ChannelIdentity`
   * pair and returns the cluster-root `idariaUserId`. Wired by the
   * bootstrap when the `knowledgeGraph` capability is available; left
   * undefined for tests / kg-shell-only deployments. When undefined the
   * session cookie still mints fine, just without the `idaria_user_id`
   * claim — chat ingest stays anonymous for that user.
   */
  resolveChannelIdentity?: (input: {
    /** Provider id ('local' | 'entra' | future plugin). Used by the
     *  caller to decide whether to forward `providerUserId` as
     *  `aadObjectId` to the KG resolver — only 'entra' has an AAD oid. */
    provider: string;
    /** `users.provider_user_id` — stable per-provider identifier. */
    providerUserId: string;
    email: string;
    displayName: string;
  }) => Promise<string | undefined>;
  /**
   * OB-61 — per-plugin secret vault. The /setup endpoint writes an
   * administrator-supplied `anthropic_api_key` here for every plugin in
   * `anthropicKeyConsumers` so the agent runtime/fact check/extras plugins
   * pick it up on the next activate(). Back-compat only since S4: the
   * wizard UI no longer sends a key, so in practice this seed step is
   * skipped and the key arrives via the LLM access page (#1090). Optional
   * so existing test wiring without a vault keeps compiling.
   */
  vault?: SecretVault;
  /**
   * OB-61 — plugin re-activation hook (wired to
   * `installService.reactivate`). Called once per consumer after the
   * vault write so the administrator does NOT have to restart the server to
   * pick up the freshly-seeded key. No-op when the plugin is not yet
   * registered (e.g. catalog miss on cold boot).
   */
  reactivate?: (agentId: string) => Promise<void>;
  /**
   * OB-61 — list of plugin IDs that should receive the
   * `anthropic_api_key` vault write on /setup. Kept as an explicit
   * dependency rather than hardcoding bootstrap.ts constants so the
   * wiring stays inspectable from this router file alone. Expected
   * values: `@idaria/orchestrator`, `@idaria/orchestrator-extras`,
   * `@idaria/fact-check`.
   */
  anthropicKeyConsumers?: readonly string[];
  /** The deleted accounts' web chats, hidden before /setup or a first identity-provider sign-in creates an account (AUT-43). */
  chats?: UserChatsPort;
  /**
   * #965 — session renewal (`POST /renew`, `renewable_until` on `/me`,
   * refresh-token forget on `/logout`). Optional so test harnesses that
   * never renew keep compiling; production wiring always passes it.
   */
  renewal?: SessionRenewalDeps;
  /**
   * Server-side session revocation (`auth/sessionRevocation.ts`) — the same
   * guard `requireAuth` runs. `GET /me` and `POST /renew` refuse a revoked
   * session with it, and `POST /logout` announces the revocation it makes.
   * Optional so harnesses that never revoke keep compiling; production
   * wiring always passes it. (The `/logout` version bump itself goes through
   * `userStore` and does not depend on it.)
   */
  sessions?: SessionRevocation;
  /**
   * Password sign-in rate limiting (`POST /login/:id`, and the argon2 slot of
   * `POST /setup`; docs/security-architecture.md §10m). Optional so harnesses
   * keep compiling, but never off: without it the router builds its own
   * limiter with the defaults and the socket address. Production passes the
   * process-wide guard so the admin unlock paths reach the same state.
   */
  loginLimiter?: LoginGuardDeps;
  /**
   * The active password policy (ADR 0396): what `POST /setup` enforces and
   * what `GET /providers` tells the wizard while it is open. Optional so
   * harnesses keep compiling, but never off: without it the router uses the
   * strict policy. Production passes the policy resolved at boot.
   */
  passwordPolicy?: PasswordPolicy;
}

const PKCE_COOKIE = 'harness_auth_pkce';
const PKCE_COOKIE_MAX_AGE_S = 600;

/** ADR 0424 — `{ access_scopes }` for `GET /me`, or nothing when it cannot be read. */
async function accessScopesField(
  deps: AuthDeps,
  claims: SessionClaims,
): Promise<{ access_scopes?: readonly { plugin: string; scope: string; via: string }[] }> {
  if (!deps.accessScopesOf) return {};
  try {
    return { access_scopes: await deps.accessScopesOf(claims) };
  } catch (err) {
    console.warn('[auth] access scopes for /me could not be read:', err instanceof Error ? err.message : String(err));
    return {};
  }
}


/**
 * Provider-aware Auth router (OB-49a).
 *
 * Endpoints:
 *   GET  /api/v1/auth/providers        list active providers (login UI)
 *   GET  /api/v1/auth/login            back-compat: 302 → /login page
 *   POST /api/v1/auth/login/:id        password-provider form submit, rate-
 *                                      limited: 429 `auth.rate_limited` /
 *                                      503 `auth.busy` + Retry-After (see
 *                                      ./authLogin.ts)
 *   GET  /api/v1/auth/login/:id/start  oidc-provider redirect to IdP
 *   GET  /api/v1/auth/login/:id/cb     oidc-provider callback handler
 *   POST /api/v1/auth/logout           clear cookie, end every session of
 *                                      the user, optional IdP-logout; 403
 *                                      `auth.cross_site_refused` for a
 *                                      request another site started
 *   GET  /api/v1/auth/me               current session (or 401); never sets
 *                                      the sign-in device cookie (only a
 *                                      password sign-in does)
 *   POST /api/v1/auth/renew            extend a valid session ("I'm still
 *                                      here", #965; see ./authRenew.ts)
 *   POST /api/v1/auth/setup            first-user wizard (one-shot, setup
 *                                      token, atomic; see ./authSetup.ts)
 *
 * Provider mechanics live in `auth/providers/*` — the router branches
 * exactly twice (password vs. oidc) and is otherwise provider-agnostic.
 */
export function createAuthRouter(deps: AuthDeps): Router {
  const router = Router();
  const loginGuard = deps.loginLimiter ?? defaultLoginGuard();
  const passwordPolicy = deps.passwordPolicy ?? defaultPasswordPolicy();
  const devices =
    loginGuard.devices ??
    createLoginDevices({ signingKey: deps.signingKey, epochs: usersTableEpochs(deps.userStore) });

  // ── GET /providers ───────────────────────────────────────────────────────
  router.get('/providers', async (_req: Request, res: Response) => {
    // `setup_required` is the SAME predicate the /setup handler enforces
    // (local provider active, users table empty now, boot-time flag), so
    // the UI never offers a wizard the handler refuses — or the reverse.
    // `setup_token_required` mirrors the handler's first gate.
    // `setup_state` carries the reason a closed wizard is closed, so the UI
    // says "already set up" only while accounts exist and otherwise names
    // what reopens it (a restart, or `local` in AUTH_PROVIDERS).
    const state = await resolveSetupState(deps);
    res.json({
      providers: deps.registry.summaries(),
      setup_required: state === 'available',
      setup_state: state,
      setup_token_required: deps.setupToken !== undefined,
      // ADR 0396 — the lengths the wizard's password field must meet, and
      // only while the wizard is open: this route is public, and a claimed
      // instance does not tell a stranger how weak a password it accepts.
      // Signed-in administrators read the whole policy at
      // /api/v1/admin/auth/password-policy.
      ...(state === 'available' ? { password_policy: passwordLengthLimits(passwordPolicy) } : {}),
    });
  });

  // ── GET /login (back-compat for the legacy entry point) ──────────────────
  // The legacy Azure-flow used `GET /api/v1/auth/login` as the entry point.
  // The web UI's proxy now sends 401s straight to its own `/login`, so only
  // old bookmarks and hand-made links still land here; we forward them to
  // the web-ui `/login` page where the user picks a provider.
  router.get('/login', (req: Request, res: Response) => {
    const rawReturn =
      typeof req.query['return'] === 'string' ? req.query['return'] : undefined;
    const safeReturn = sanitiseReturnPath(rawReturn);
    const url = new URL('/login', deps.publicBaseUrl);
    if (safeReturn) url.searchParams.set('return', safeReturn);
    res.redirect(302, url.toString());
  });

  // ── POST /login/:providerId (password-providers only, rate-limited) ──────
  router.post(
    '/login/:providerId',
    createPasswordLoginHandler({
      registry: deps.registry,
      guard: loginGuard,
      devices,
      signIn: (req, res, success, provider) =>
        mintSessionAndSetCookie({
          req,
          res,
          success,
          // The row the provider checked the password against — see
          // `VerifiedAccount` for why this is not a second lookup.
          account: success.account,
          provider,
          signingKey: deps.signingKey,
          ...(deps.resolveChannelIdentity
            ? { resolveChannelIdentity: deps.resolveChannelIdentity }
            : {}),
        }),
    }),
  );

  // ── GET /login/:providerId/start (oidc-providers only) ───────────────────
  router.get('/login/:providerId/start', async (req: Request, res: Response) => {
    const id = readParam(req, 'providerId');
    const provider = id ? deps.registry.get(id) : undefined;
    if (!provider || !isOidcProvider(provider)) {
      res.status(404).send('unknown oidc-provider');
      return;
    }
    const rawReturn =
      typeof req.query['return'] === 'string' ? req.query['return'] : undefined;
    const safeReturn = sanitiseReturnPath(rawReturn);
    const begin = await provider.beginLogin({ returnPath: safeReturn });

    res.cookie(
      pkceCookieNameFor(provider.id),
      Buffer.from(begin.pendingState).toString('base64url'),
      {
        httpOnly: true,
        secure: requestIsSecure(req),
        sameSite: 'lax',
        maxAge: PKCE_COOKIE_MAX_AGE_S * 1000,
        path: '/',
      },
    );
    res.redirect(302, begin.redirectUrl);
  });

  const handleOidcCallback = async (
    providerId: string | undefined,
    req: Request,
    res: Response,
  ) => {
    const provider = providerId ? deps.registry.get(providerId) : undefined;
    if (!provider || !isOidcProvider(provider)) {
      res.status(404).send('unknown oidc-provider');
      return;
    }
    const cookies = readCookies(req);
    const cookieName = pkceCookieNameFor(provider.id);
    const raw = cookies[cookieName];
    if (!raw) {
      res.status(400).send('missing pending-state cookie (session expired?)');
      return;
    }
    let pendingState: string;
    try {
      pendingState = Buffer.from(raw, 'base64url').toString('utf8');
    } catch {
      res.status(400).send('malformed pending-state cookie');
      return;
    }

    const result = await provider.handleCallback({
      query: req.query as Record<string, string | string[] | undefined>,
      pendingState,
    });
    if (result.outcome === 'error') {
      // The provider's message can name the address or echo IdP text: it
      // goes to the server log only, the browser gets the code.
      console.warn(`[auth] ${provider.id} sign-in refused: auth.${result.code}: ${result.message}`);
      res.status(httpForAuthErrorCode(result.code)).send(`auth.${result.code}`);
      return;
    }
    // The allow-list gates every provider but `local`, here as well as on
    // every request (`passesAllowList`, #2653): an address that is not on it
    // gets no `users` row and no session, whether or not the provider
    // checked the list itself.
    if (!passesAllowList((email) => deps.whitelist.isAllowed(email), provider.id, result.email)) {
      console.warn(`[auth] ${provider.id} sign-in refused: auth.unknown_user (address not on the allow-list)`);
      res.status(httpForAuthErrorCode('unknown_user')).send('auth.unknown_user');
      return;
    }

    // A sign-in that creates the account (a first sign-in, or the subject
    // of a deleted account signing in again) first hides the chats still
    // keyed to its `sub`: they belong to a deleted account (AUT-43). A
    // failure creates no account and mints no session.
    if (deps.chats) {
      try {
        const existing = await deps.userStore.findByProviderUserId(provider.id, result.providerUserId);
        if (!existing) {
          const hidden = await deps.chats.retireChatsOf(result.providerUserId);
          if (hidden > 0) {
            console.warn(`[auth] ${provider.id} sign-in: hid ${String(hidden)} chat(s) of a deleted account with this subject`);
          }
        }
      } catch (err) {
        console.error(
          `[auth] ${provider.id} sign-in refused: hiding the chats of a deleted account with this subject failed: ${err instanceof Error ? err.message : String(err)}`,
        );
        res.status(500).send('auth.sign_in_chats_not_hidden');
        return;
      }
    }

    // Upsert the IdP identity into the users-table so the /setup wizard
    // gate, admin-list views, and last_login tracking all see the user.
    // Without this, a pure-OIDC deployment would leave userStore.count()
    // at 0 forever and /setup would stay unlocked — anyone could then
    // hit /setup unauthenticated and create a local admin.
    const upserted = await deps.userStore.upsertOidcIdentity({
      provider: provider.id,
      providerUserId: result.providerUserId,
      email: result.email,
      displayName: result.displayName,
    });
    // A disabled account gets no session — the password path refuses it in
    // `LocalPasswordProvider.verify`. Every request would refuse the session
    // anyway (server-side revocation), so minting one would only bounce the
    // browser back through the IdP.
    if (upserted.status !== 'active') {
      res
        .status(httpForAuthErrorCode('user_disabled'))
        .send('auth.user_disabled: this account is disabled');
      return;
    }
    void deps.userStore.markLoginNow(upserted.id).catch(() => undefined);

    res.clearCookie(cookieName, { path: '/' });
    await mintSessionAndSetCookie({
      req,
      res,
      success: result,
      account: { id: upserted.id, sessionVersion: upserted.sessionVersion },
      provider,
      signingKey: deps.signingKey,
      ...(deps.resolveChannelIdentity
        ? { resolveChannelIdentity: deps.resolveChannelIdentity }
        : {}),
    });

    let returnTo = deps.defaultReturnPath;
    try {
      const parsed = JSON.parse(pendingState) as { returnPath?: unknown };
      if (typeof parsed.returnPath === 'string') {
        const safe = sanitiseReturnPath(parsed.returnPath);
        if (safe) returnTo = safe;
      }
    } catch {
      /* fall back to default */
    }
    res.redirect(302, deps.publicBaseUrl + returnTo);
  };

  // ── GET /login/:providerId/cb (oidc-providers only) ──────────────────────
  router.get('/login/:providerId/cb', async (req: Request, res: Response) => {
    await handleOidcCallback(readParam(req, 'providerId'), req, res);
  });

  // Legacy alias for the pre-OB-49a single-provider redirect URI that is
  // registered in Azure AD and pinned in the AUTH_REDIRECT_URI Fly secret.
  // Pinned to 'entra' since that was the only OIDC provider pre-refactor.
  // TODO(OB-54-followup): drop once Azure-AD redirect URI is migrated to
  // /api/v1/auth/login/entra/cb.
  router.get('/callback', async (req: Request, res: Response) => {
    await handleOidcCallback(ENTRA_PROVIDER_ID, req, res);
  });

  // ── POST /logout ─────────────────────────────────────────────────────────
  router.post('/logout', async (req: Request, res: Response) => {
    // Only idaria's own pages sign out (#2623). A request another site
    // started changes nothing: no server-side sign-out, no cookie cleared.
    if (isCrossSiteRequest(req)) {
      res.status(403).json({
        code: 'auth.cross_site_refused',
        message: 'sign-out is accepted only from the idaria web UI',
      });
      return;
    }
    const cookies = readCookies(req);
    const token = cookies[SESSION_COOKIE];
    // Expired / malformed → no claims; the cookie is still cleared below.
    const claims = token
      ? await verifyQuietly(token, deps.signingKey)
      : undefined;
    const providerId = claims?.provider;
    // Server-side sign-out: a current cookie moves the user's session version
    // on, which ends every copy of every session of that user — the cookie
    // this browser drops below included. Also forgets the Entra refresh token
    // (#965).
    if (claims) {
      const outcome = await endSessionsOnLogout(
        {
          userStore: deps.userStore,
          ...(deps.sessions ? { sessions: deps.sessions } : {}),
          ...(deps.renewal?.refreshStore
            ? { refreshStore: deps.renewal.refreshStore }
            : {}),
        },
        claims,
      );
      // The version did not move, so every copy of this session still works.
      // Clearing only this browser's cookie and answering `ok` would report a
      // sign-out that did not happen. Keep the cookie so the same request can
      // be retried, and say plainly that the server did not end the session.
      if (outcome === 'failed') {
        res.status(503).json({
          code: 'auth.logout_revocation_failed',
          message:
            'the session could not be ended on the server — you are still signed in; try again in a moment',
        });
        return;
      }
    }
    // Clear only the cookies this request carried: a request that brought
    // none (the browser withheld them) has nothing here to sign out of.
    if (token !== undefined) res.clearCookie(SESSION_COOKIE, { path: '/' });
    // Also clear the non-secret UI-prefs cookie (1-year max-age). On a shared
    // browser this stops the next user's first server paint from rendering the
    // previous user's palette/theme until the client's getUiPrefs() corrects it.
    if (cookies[UI_PREFS_COOKIE] !== undefined) {
      res.clearCookie(UI_PREFS_COOKIE, { path: '/' });
    }

    // Surface the IdP-side logout URL when the session was minted from an
    // oidc-provider so the SPA can bounce the browser to it. For local
    // sessions, and for a request without a session that verifies, the array
    // stays empty and the SPA just lands on /login: nothing says which
    // provider, if any, the browser signed in with (#2621).
    const postLogoutRedirect = `${deps.publicBaseUrl}${deps.defaultReturnPath}`;
    const logoutUrls: Array<{ provider: string; url: string }> = [];
    const sessionProvider = providerId ? deps.registry.get(providerId) : undefined;
    if (sessionProvider && isOidcProvider(sessionProvider) && sessionProvider.logoutUrl) {
      const url = sessionProvider.logoutUrl({ postLogoutRedirect });
      if (url) logoutUrls.push({ provider: sessionProvider.id, url });
    }
    res.json({ ok: true, logout_urls: logoutUrls });
  });

  // ── GET /me ──────────────────────────────────────────────────────────────
  router.get('/me', async (req: Request, res: Response) => {
    const cookies = readCookies(req);
    const token = cookies[SESSION_COOKIE];
    if (!token) {
      res.status(401).json({ code: 'auth.missing', message: 'no session' });
      return;
    }
    // The same evaluation every other session gate runs (signature, the
    // allow-list for every provider but `local`, then revocation), so the
    // UI's 60s heartbeat never reports a session the rest of the API refuses:
    // an expired or revoked session answers 401 (`auth.revoked` → the
    // "session ended" overlay), an address taken off the allow-list 403
    // `auth.not_whitelisted`, and a failed lookup 503 `auth.unavailable`,
    // which the watcher treats as a transient error instead of signing the
    // administrator out.
    const evaluation = await evaluateSessionToken(token, {
      signingKey: deps.signingKey,
      whitelist: deps.whitelist,
      ...(deps.sessions ? { sessions: deps.sessions } : {}),
    });
    if (!evaluation.ok) {
      res
        .status(sessionFailureStatus(evaluation.code))
        .json({ code: evaluation.code, message: evaluation.message });
      return;
    }
    const claims = evaluation.claims;
    res.json({
      user: {
        id: claims.sub,
        email: claims.email,
        display_name: claims.display_name,
        role: claims.role,
        provider: claims.provider,
      },
      // Expiry timestamps let the Admin UI render a visible countdown
      // and a deliberate auto-logout instead of the session silently
      // dying. `server_now` is the server clock at response time so the
      // client can correct for clock skew rather than trusting its own.
      // Both are Unix epoch SECONDS, matching the JWT `exp` convention.
      expires_at: claims.exp,
      server_now: Math.floor(Date.now() / 1000),
      // #965 — end of the renewal chain (auth_time + cap), Unix epoch
      // SECONDS, or null when renewal is not wired. Lets the watcher
      // offer "sign in again" up front for the final window instead of
      // an "I'm still here" click that is bound to be refused.
      renewable_until: renewableUntil(claims.auth_time, deps.renewal),
      ...(await accessScopesField(deps, claims)),
    });
  });

  // ── POST /renew ("I'm still here", #965) ─────────────────────────────────
  router.post(
    '/renew',
    createRenewHandler({
      registry: deps.registry,
      userStore: deps.userStore,
      signingKey: deps.signingKey,
      ...(deps.renewal ? { renewal: deps.renewal } : {}),
      ...(deps.sessions ? { sessions: deps.sessions } : {}),
    }),
  );

  // ── POST /setup (one-shot first-user wizard) ─────────────────────────────
  // Order: administrator setup token → the /providers predicate → the atomic
  // first-admin transaction. 429 `auth.rate_limited` + Retry-After for a
  // client with too many wrong tokens, 403 `auth.setup_token_invalid`, 410
  // `auth.setup_disabled` / `auth.setup_no_local_provider` /
  // `auth.setup_locked`, 409 `auth.setup_in_progress`, 503 `auth.busy` when
  // the login limiter has no argon2 slot free — see ./authSetup.ts.
  router.post(
    '/setup',
    createSetupHandler({
      setupAllowed: deps.setupAllowed,
      registry: deps.registry,
      userStore: deps.userStore,
      loginCapacity: loginGuard.limiter,
      clientAddress: loginGuard.clientAddress,
      ...(loginGuard.ipv6PrefixBits !== undefined ? { ipv6PrefixBits: loginGuard.ipv6PrefixBits } : {}),
      passwordPolicy,
      ...(deps.setupToken !== undefined ? { setupToken: deps.setupToken } : {}),
      ...(deps.vault ? { vault: deps.vault } : {}),
      ...(deps.reactivate ? { reactivate: deps.reactivate } : {}),
      ...(deps.anthropicKeyConsumers
        ? { anthropicKeyConsumers: deps.anthropicKeyConsumers }
        : {}),
      ...(deps.chats ? { chats: deps.chats } : {}),
      // Auto-login the freshly-created admin so the administrator lands inside
      // the UI without a second round-trip. Mirrors the password login: the
      // session cookie plus a device cookie under the epoch of the password
      // just set, so the browser is a known device from the start.
      signIn: async (req, res, user, epoch) => {
        await mintSessionAndSetCookie({
          req,
          res,
          success: {
            outcome: 'success',
            providerUserId: user.providerUserId,
            email: user.email,
            displayName: user.displayName,
          },
          account: { id: user.id, sessionVersion: user.sessionVersion },
          provider: { id: LOCAL_PROVIDER_ID, kind: 'password' },
          signingKey: deps.signingKey,
          ...(deps.resolveChannelIdentity
            ? { resolveChannelIdentity: deps.resolveChannelIdentity }
            : {}),
        });
        devices.remember(req, res, { providerId: LOCAL_PROVIDER_ID, email: user.email, epoch });
      },
    }),
  );

  return router;
}

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

function readCookies(req: Request): Record<string, string> {
  return (
    (req as Request & { cookies?: Record<string, string> }).cookies ?? {}
  );
}

/** Verify a session token, or `undefined` when it is expired/malformed. */
async function verifyQuietly(
  token: string,
  key: Uint8Array,
): Promise<VerifiedSession | undefined> {
  try {
    return await verifySession(token, key);
  } catch {
    return undefined;
  }
}

/** Express 5 types `req.params[key]` as `string | string[] | undefined`
 *  depending on the route generics. We always declared the param in the
 *  path string so a string is what arrives at runtime — but TypeScript
 *  doesn't know that. Narrow once, here. */
function readParam(req: Request, key: string): string | undefined {
  const v = (req.params as Record<string, string | string[] | undefined>)[key];
  if (typeof v === 'string' && v.length > 0) return v;
  return undefined;
}

function pkceCookieNameFor(providerId: string): string {
  // One pending-state cookie per provider id keeps two parallel oidc-flows
  // (e.g. user opens /login/google + /login/entra in adjacent tabs) from
  // overwriting each other.
  return `${PKCE_COOKIE}_${providerId}`;
}

/**
 * Accept only a root-relative path whose host a browser cannot change;
 * `null` means "drop it". Our own redirects append the value to
 * `publicBaseUrl`, so they stay on this origin anyway, but `GET /login`
 * copies it into the web UI's `/login?return=` link, and that link must not
 * carry a value a browser resolves elsewhere:
 *
 *   - `//host` is protocol-relative, and the WHATWG parser reads `\` as `/`
 *     in http(s) URLs, so `/\host` is the same thing;
 *   - browsers drop TAB/LF/CR before parsing (`/<TAB>/host` is `//host`),
 *     and no legitimate path carries any other C0 control or DEL.
 *
 * Same shape rule as the web UI's `app/_lib/returnPath.ts`, which also
 * normalises; docs/security-architecture.md §10e.
 */
function sanitiseReturnPath(value: string | undefined): string | null {
  if (!value) return null;
  if (!value.startsWith('/')) return null;
  if (value[1] === '/' || value[1] === '\\') return null;
  if (hasControlChars(value)) return null;
  return value;
}

/** C0 controls (U+0000..U+001F) and DEL (U+007F). */
function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

interface MintArgs {
  req: Request;
  res: Response;
  success: AuthSuccess;
  /**
   * The `users` row this session belongs to. Its id and `session_version`
   * go into the token (`uid`, `sv`): moving the version (sign-out, password
   * reset, disable) or replacing the row ends the session server-side.
   */
  account: VerifiedAccount;
  provider: { id: string; kind: 'password' | 'oidc' };
  signingKey: Uint8Array;
  /**
   * Slice 1b-channel-web — optional. Returns the cluster-root
   * `idariaUserId` for the just-authenticated identity. Failure is
   * non-fatal: the session still mints, just without the
   * `idaria_user_id` claim. Caller is responsible for catching/logging.
   */
  resolveChannelIdentity?: AuthDeps['resolveChannelIdentity'];
}

async function mintSessionAndSetCookie(args: MintArgs): Promise<void> {
  let idariaUserId: string | undefined;
  if (args.resolveChannelIdentity) {
    try {
      idariaUserId = await args.resolveChannelIdentity({
        provider: args.provider.id,
        providerUserId: args.success.providerUserId,
        email: args.success.email,
        displayName: args.success.displayName,
      });
    } catch (err) {
      // Cluster resolution is advisory — never block login on a KG hiccup.
      console.error('[auth] resolveChannelIdentity failed:', err);
    }
  }
  const session = await signSession(
    {
      sub: args.success.providerUserId,
      email: args.success.email,
      display_name: args.success.displayName,
      role: 'admin',
      provider: args.provider.id,
      ...(idariaUserId ? { idaria_user_id: idariaUserId } : {}),
      sv: args.account.sessionVersion,
      uid: args.account.id,
      // `sid` (a fresh random id for this sign-in) is stamped by signSession.
    },
    args.signingKey,
    `${SESSION_WINDOW_S}s`,
  );
  setSessionCookie(args.req, args.res, session, SESSION_WINDOW_S);
}
