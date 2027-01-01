import { Router } from 'express';
import type { Request, Response } from 'express';

import { auditActorFromRequest, type AdminAuditLog } from '../auth/adminAuditLog.js';
import { loginAccountKey, loginDeviceAccountKey } from '../auth/loginAccount.js';
import { isValidNewLoginEmail } from '../auth/loginEmail.js';
import type { LoginDevices } from '../auth/loginDevices.js';
import type { LoginRateLimiter } from '../auth/loginRateLimiter.js';
import { hashPassword } from '../auth/passwordHasher.js';
import {
  defaultPasswordPolicy,
  describePasswordViolation,
  passwordLengthLimits,
  type PasswordPolicy,
  type PasswordSubject,
} from '../auth/passwordPolicy.js';
import { LOCAL_PROVIDER_ID } from '../auth/providers/LocalPasswordProvider.js';
import type { SessionRevocation } from '../auth/sessionRevocation.js';
import type { UserChatsPort } from '../auth/accountChats.js';
import { isUserAlreadyExistsError } from '../auth/userStore.js';
import type { UserRecord, UserRole, UserStatus, UserStore } from '../auth/userStore.js';
import { clearConnection, clearLegacyConnection } from '../issues/adminGithubStore.js';
import type { RunInTransaction } from '../platform/transaction.js';
import type { SecretVault } from '../secrets/vault.js';
import { requireUuidParam } from '../http/uuidParam.js';
import { sessionOf } from '../auth/requestIdentity.js';

/** #1765 — the routines a user owns, for the delete confirmation and the delete. */
export interface UserRoutinesPort {
  countForUser(userId: string): Promise<number>;
  deleteForUser(userId: string): Promise<number>;
}

interface AdminUsersDeps {
  userStore: UserStore;
  audit: AdminAuditLog;
  /**
   * ADR 0482 — each change and its audit row commit together or not at all.
   * The in-memory follow-ups (session announce, device cookies, sign-in
   * backoff) run only after the commit.
   */
  transaction: RunInTransaction;
  /**
   * The active password policy (ADR 0396), applied by create and reset.
   * Optional so harnesses keep compiling, but never off: without it the
   * router uses the strict policy. Production passes the one resolved at boot.
   */
  passwordPolicy?: PasswordPolicy;
  /** #1765 — absent = no routines feature (no database): nothing to count or delete. */
  routines?: () => UserRoutinesPort | undefined;
  /** Where the issue reporter keeps an account's GitHub connection; a delete removes it (#3358). */
  vault?: Pick<SecretVault, 'deleteKey'>;
  /** The deleted accounts' web chats (AUT-43). Absent, or resolving to `undefined`: nothing to hide. */
  chats?: () => UserChatsPort | undefined;
  /**
   * Server-side session revocation — told whose sessions a reset, disable or
   * delete just ended, for consumers that hold sessions open (live sockets).
   * The revocation itself is the `revokeSessions` bump (or the row's
   * absence) and does not depend on it.
   */
  sessions?: Pick<SessionRevocation, 'announce'>;
  /**
   * The password sign-in limiter (docs/security-architecture.md §10m). A
   * password reset or a re-enable clears the account's backoff on every
   * client — the administrator's in-band unlock — under its folded account key
   * (`loginAccountKey`), so every spelling of the address is unlocked.
   * Optional so harnesses without a limiter keep compiling; production
   * passes the process-wide instance.
   */
  loginLimiter?: Pick<LoginRateLimiter, 'clearAccount'>;
  /**
   * The limiter's device cookies (§10m). They are bound to the account's
   * password and status, so a create, a reset, a status change or a delete
   * makes this process re-read the account at once instead of after its
   * cache entry expires: old cookies stop counting as known browsers
   * immediately. Addressed by the account's device key
   * (`loginDeviceAccountKey`), not by the folded one. Optional like
   * `loginLimiter`; production passes the process-wide one.
   */
  loginDevices?: Pick<LoginDevices, 'forget'>;
  /**
   * #1840 — resolves the account's idaria user id (the knowledge-graph
   * cluster id the memory purge and the owner lists use) from its web
   * channel identity, for the detail page. Optional: without a graph the
   * page shows none.
   */
  findIdariaUserId?: (usersId: string) => Promise<string | null>;
}

/**
 * Admin-UI user management (OB-50). All routes require an `admin`
 * session — mounted under the same `requireAuth` gate as the rest of
 * /api/v1/* in `index.ts`, so this router itself trusts `sessionOf(req)`.
 *
 * Local-only by design: only `provider = 'local'` rows can be created
 * here (an OIDC row appears via the IdP-callback upsert). Disable / role
 * / display-name edits work for any provider's row though, since those
 * are pure local-state changes.
 *
 * Self-lock-out: an admin can edit their own row but cannot disable or
 * delete themselves. Without that gate a single mistaken click would
 * lock the administrator out of their own deployment with no recovery path
 * short of the bootstrap env-vars (which would re-create the same email
 * but lose the audit trail).
 *
 * Server-side session revocation: a password reset and a disable move the
 * user's session version (`revokeSessions`, in the same UPDATE as the change
 * itself), and a delete removes the row the session is checked against —
 * each ends every outstanding session of that user on the next request.
 * Resetting your OWN password therefore signs you out too, everywhere.
 */
export function createAdminUsersRouter(deps: AdminUsersDeps): Router {
  const router = Router();
  const passwordPolicy = deps.passwordPolicy ?? defaultPasswordPolicy();
  // #1318 — `users.id` is a uuid column; a malformed id is an unknown user,
  // not a Postgres 22P02 surfacing as a 500.
  router.param('id', requireUuidParam('admin_users.not_found'));

  // ── GET /admin/users ──────────────────────────────────────────────────────
  router.get('/', async (req: Request, res: Response) => {
    const limit = parseIntQuery(req.query['limit'], 100);
    const offset = parseIntQuery(req.query['offset'], 0);
    const users = await deps.userStore.list({ limit, offset });
    res.json({ users: users.map(toPublicUser) });
  });

  // ── GET /admin/users/:id ──────────────────────────────────────────────────
  router.get('/:id', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_users.missing_id' });
      return;
    }
    const user = await deps.userStore.findById(id);
    if (!user) {
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    const idariaUserId = await deps.findIdariaUserId?.(user.id).catch((err: unknown) => {
      console.warn('[admin-users] idaria user id lookup failed:', err instanceof Error ? err.message : err);
      return null;
    });
    // #1765 — the delete confirmation names what goes with the account.
    let routineCount: number | null;
    try {
      routineCount = (await deps.routines?.()?.countForUser(user.id)) ?? 0;
    } catch (err) {
      // null tells the confirmation the count is unknown, not zero.
      routineCount = null;
      console.error(`[admin-users] counting the routines of user ${user.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    res.json({ user: { ...toPublicUser(user), idariaUserId: idariaUserId ?? null }, routine_count: routineCount });
  });

  // ── POST /admin/users ─────────────────────────────────────────────────────
  // Creates a local-password user. Only the local provider supports admin-
  // create — for OIDC providers the row is materialised by the callback
  // upsert when the user first logs in.
  router.post('/', async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as {
      email?: unknown;
      password?: unknown;
      display_name?: unknown;
    };
    const unknown = Object.keys(body).filter((k) => !CREATABLE_FIELDS.has(k));
    if (unknown.length > 0) {
      res.status(400).json({
        code: 'admin_users.unknown_field',
        message: `unsupported field(s): ${unknown.join(', ')} — POST accepts ${[...CREATABLE_FIELDS].join(', ')}`,
      });
      return;
    }
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    const password = typeof body.password === 'string' ? body.password : '';
    const displayName =
      typeof body.display_name === 'string' ? body.display_name.trim() : '';

    if (!isValidNewLoginEmail(email)) {
      res.status(400).json({ code: 'admin_users.invalid_email' });
      return;
    }
    if (refusePassword(res, passwordPolicy, password, { email, displayName })) return;
    const existing = await deps.userStore.findByEmail(LOCAL_PROVIDER_ID, email);
    if (existing) {
      res.status(409).json({ code: 'admin_users.email_in_use' });
      return;
    }

    // The new account's `sub` is its lower-cased address, the same a deleted
    // account with this address had; no current account holds it (checked
    // above). Chats still keyed to it belong to a deleted account: hide them
    // before the account exists, or it would list and open them. A failure
    // creates nothing.
    const providerUserId = email.toLowerCase();
    try {
      const hidden = (await deps.chats?.()?.retireChatsOf(providerUserId)) ?? 0;
      if (hidden > 0) {
        console.warn(`[admin-users] hid ${String(hidden)} chat(s) of a deleted account with the new account's address`);
      }
    } catch (err) {
      console.error(`[admin-users] hiding the chats of a deleted account with this address failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ code: 'admin_users.chats_not_hidden' });
      return;
    }

    const passwordHash = await hashPassword(password);
    let created: UserRecord;
    try {
      created = await deps.transaction(async (tx) => {
        const user = await deps.userStore.create(
          {
            email,
            provider: LOCAL_PROVIDER_ID,
            providerUserId,
            passwordHash,
            displayName: displayName.length > 0 ? displayName : email,
            role: 'admin',
          },
          tx,
        );
        await deps.audit.record(
          {
            actor: auditActorFromRequest(req),
            action: 'user.create',
            target: `user:${user.id}`,
            after: toPublicUser(user),
          },
          tx,
        );
        return user;
      });
    } catch (err) {
      // A concurrent create for the same address committed between the
      // `findByEmail` above and this INSERT (the argon2 hash runs in between).
      if (!isUserAlreadyExistsError(err)) throw err;
      res.status(409).json({ code: 'admin_users.email_in_use' });
      return;
    }
    // No cached "no such account" may outlive the account's creation (§10m).
    forgetDevices(deps, created);

    res.status(201).json({ user: toPublicUser(created) });
  });

  // ── PATCH /admin/users/:id ────────────────────────────────────────────────
  router.patch('/:id', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_users.missing_id' });
      return;
    }
    const found = await deps.userStore.findById(id);
    if (!found) {
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }

    const parsed = parseUserPatch(req.body);
    if ('code' in parsed) {
      res.status(400).json(parsed);
      return;
    }
    const patch = parsed.patch;

    if (patch.status === 'disabled') {
      const isSelf = await isActingOnSelf(req, found, deps.userStore);
      if (isSelf) {
        res.status(409).json({ code: 'admin_users.self_lockout' });
        return;
      }
    }

    // Decided from the row as locked, not as read above: a concurrent change
    // to the same account has either committed before the lock or waits for
    // this step. So `before` is the state this request replaces, only the
    // fields that differ from it are written, and a patch that changes none
    // of them writes nothing.
    const outcome = await deps.transaction(async (tx) => {
      const before = await deps.userStore.lockById(id, tx);
      if (!before) return null;
      const changes = changedFields(before, patch);
      if (Object.keys(changes).length === 0) return { user: before, changes };
      // Disabling ends the user's sessions now, not at their next renewal, and
      // moves the version so a later re-enable cannot revive an old cookie.
      // Re-enabling and renaming leave sessions alone.
      const row = await deps.userStore.update(
        id,
        changes.status === 'disabled' ? { ...changes, revokeSessions: true } : changes,
        tx,
      );
      if (!row) return null;
      await deps.audit.record(
        {
          actor: auditActorFromRequest(req),
          action: 'user.update',
          target: `user:${row.id}`,
          before: toPublicUser(before),
          after: toPublicUser(row),
        },
        tx,
      );
      return { user: row, changes };
    });
    if (!outcome) {
      // Race: the account was deleted after the read above.
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    const { user: updated, changes } = outcome;
    if (changes.status === 'disabled') {
      deps.sessions?.announce({
        provider: updated.provider,
        sub: updated.providerUserId,
      });
    }
    // A status change moves the account's device-cookie epoch (§10m); a
    // re-enable is also the administrator unlock of its sign-in backoff.
    if (changes.status !== undefined) forgetDevices(deps, updated);
    if (changes.status === 'active') {
      deps.loginLimiter?.clearAccount(loginAccountKey(updated.provider, updated.email));
    }

    res.json({ user: toPublicUser(updated) });
  });

  // ── POST /admin/users/:id/reset-password ──────────────────────────────────
  router.post('/:id/reset-password', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_users.missing_id' });
      return;
    }
    const user = await deps.userStore.findById(id);
    if (!user) {
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    if (user.provider !== LOCAL_PROVIDER_ID) {
      res.status(409).json({ code: 'admin_users.not_local' });
      return;
    }
    const body = (req.body ?? {}) as { password?: unknown };
    const password = typeof body.password === 'string' ? body.password : '';
    // Before the hash and the UPDATE: a refused password leaves the stored
    // hash and the session version as they were.
    const subject = { email: user.email, displayName: user.displayName };
    if (refusePassword(res, passwordPolicy, password, subject)) return;
    const passwordHash = await hashPassword(password);
    // One statement: the new hash and the end of every session issued under
    // the old one land together or not at all; the audit row commits with it.
    const updated = await deps.transaction(async (tx) => {
      const row = await deps.userStore.update(id, { passwordHash, revokeSessions: true }, tx);
      if (!row) return null;
      await deps.audit.record(
        {
          actor: auditActorFromRequest(req),
          action: 'user.reset_password',
          target: `user:${user.id}`,
          // No before/after content — we never log password material, even
          // hashed. Audit row alone tells administrators a reset happened, who
          // did it, and when.
        },
        tx,
      );
      return row;
    });
    if (!updated) {
      // Race: row vanished between findById and update.
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    deps.sessions?.announce({ provider: user.provider, sub: user.providerUserId });
    // The new hash is a new epoch: device cookies minted before it are stale.
    forgetDevices(deps, user);
    deps.loginLimiter?.clearAccount(loginAccountKey(user.provider, user.email));

    res.json({ ok: true });
  });

  // ── DELETE /admin/users/:id ───────────────────────────────────────────────
  router.delete('/:id', async (req: Request, res: Response) => {
    const id = readParam(req, 'id');
    if (!id) {
      res.status(400).json({ code: 'admin_users.missing_id' });
      return;
    }
    const target = await deps.userStore.findById(id);
    if (!target) {
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    const isSelf = await isActingOnSelf(req, target, deps.userStore);
    if (isSelf) {
      res.status(409).json({ code: 'admin_users.self_lockout' });
      return;
    }
    // #1765 — the user's routines go with the account: they would keep
    // running, spending and delivering into a chat nobody owns. Counted
    // before the delete (their owner ids resolve through the account) and
    // deleted after the commit: removing one also stops its schedule and
    // purges its transcripts, which no rollback could undo.
    const routines = deps.routines?.();
    let routinesOwned: number | null;
    try {
      routinesOwned = (await routines?.countForUser(target.id)) ?? 0;
    } catch (err) {
      routinesOwned = null;
      console.error(`[admin-users] counting the routines of user ${target.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // Locked first, so `before` is the account as deleted, a concurrent
    // change to it included.
    const removed = await deps.transaction(async (tx) => {
      const before = await deps.userStore.lockById(id, tx);
      if (!before || !(await deps.userStore.deleteById(id, tx))) return null;
      await deps.audit.record(
        {
          actor: auditActorFromRequest(req),
          action: 'user.delete',
          target: `user:${before.id}`,
          before: toPublicUser(before),
          after: { routines_owned: routinesOwned },
        },
        tx,
      );
      return before;
    });
    if (!removed) {
      res.status(404).json({ code: 'admin_users.not_found' });
      return;
    }
    // No version bump needed: a session whose row is gone is refused.
    deps.sessions?.announce({
      provider: removed.provider,
      sub: removed.providerUserId,
    });
    forgetDevices(deps, removed);
    try {
      await routines?.deleteForUser(target.id);
    } catch (err) {
      console.error(`[admin-users] deleting the routines of user ${target.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    // #3358 — the issue reporter's GitHub token goes with the account, also
    // one stored under its `sub` before connections were keyed by account id.
    if (deps.vault) {
      try {
        await clearConnection(deps.vault, removed.id);
        await clearLegacyConnection(deps.vault, removed.providerUserId);
      } catch (err) {
        console.error(`[admin-users] removing the GitHub connection of user ${target.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    // The account's chats stay on disk but are hidden for good, also from a
    // later account with the same `sub`. A failure is logged; creating an
    // account with this `sub` again (local or identity provider) hides them
    // before it exists.
    try {
      await deps.chats?.()?.retireChatsOf(removed.providerUserId);
    } catch (err) {
      console.error(`[admin-users] hiding the chats of user ${target.id} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    res.status(204).send();
  });

  return router;
}

// ─────────────────────────────────────────────────────────────────────────────
// helpers
// ─────────────────────────────────────────────────────────────────────────────

interface PublicUser {
  id: string;
  email: string;
  provider: string;
  display_name: string;
  role: string;
  status: string;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
  /**
   * ADR 0396 — when a sign-in last found this account's password below the
   * active policy; `null` when it is not known to be. An admin reset clears it.
   */
  password_below_policy_since: string | null;
}

function toPublicUser(u: UserRecord): PublicUser {
  return {
    id: u.id,
    email: u.email,
    provider: u.provider,
    display_name: u.displayName,
    role: u.role,
    status: u.status,
    created_at: u.createdAt.toISOString(),
    updated_at: u.updatedAt.toISOString(),
    last_login_at: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    password_below_policy_since: u.passwordBelowPolicyAt
      ? u.passwordBelowPolicyAt.toISOString()
      : null,
  };
}

function changedFields(before: UserRecord, patch: UserPatch): UserPatch {
  const changes: UserPatch = {};
  if (patch.displayName !== undefined && patch.displayName !== before.displayName) {
    changes.displayName = patch.displayName;
  }
  if (patch.status !== undefined && patch.status !== before.status) changes.status = patch.status;
  if (patch.role !== undefined && patch.role !== before.role) changes.role = patch.role;
  return changes;
}

const CREATABLE_FIELDS: ReadonlySet<string> = new Set(['email', 'password', 'display_name']);
/** The fields PATCH accepts; anything else is refused, never dropped (#1314). */
const PATCHABLE_FIELDS: ReadonlySet<string> = new Set(['display_name', 'status', 'role']);
const USER_STATUSES: readonly UserStatus[] = ['active', 'disabled'];
/** idaria has exactly one role today: every user is an administrator. */
const USER_ROLES: readonly UserRole[] = ['admin'];

type UserPatch = Parameters<UserStore['update']>[1];

/**
 * #1314 — validate a PATCH body instead of applying the subset it recognises.
 * The old handler copied `role` only when it was `'admin'` and `status` only
 * when it was a known value and answered 200 for everything else, so
 * `{"role":"viewer"}` "succeeded" while the user stayed an admin. A client
 * that checks the status code must be able to trust it.
 */
export function parseUserPatch(
  raw: unknown,
): { patch: UserPatch } | { code: string; message: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { code: 'admin_users.invalid_body', message: 'body must be a JSON object' };
  }
  const body = raw as Record<string, unknown>;
  const unknown = Object.keys(body).filter((k) => !PATCHABLE_FIELDS.has(k));
  if (unknown.length > 0) {
    return {
      code: 'admin_users.unknown_field',
      message: `unsupported field(s): ${unknown.join(', ')} — PATCH accepts ${[...PATCHABLE_FIELDS].join(', ')}`,
    };
  }
  const patch: UserPatch = {};
  if (body['display_name'] !== undefined) {
    if (typeof body['display_name'] !== 'string') {
      return { code: 'admin_users.invalid_display_name', message: 'display_name must be a string' };
    }
    patch.displayName = body['display_name'].trim();
  }
  if (body['status'] !== undefined) {
    const status = body['status'];
    if (!USER_STATUSES.includes(status as UserStatus)) {
      return {
        code: 'admin_users.invalid_status',
        message: `status must be one of: ${USER_STATUSES.join(', ')}`,
      };
    }
    patch.status = status as UserStatus;
  }
  if (body['role'] !== undefined) {
    const role = body['role'];
    if (!USER_ROLES.includes(role as UserRole)) {
      return {
        code: 'admin_users.invalid_role',
        message: `role must be one of: ${USER_ROLES.join(', ')} — every user is an administrator; role-based permissions are not available yet`,
      };
    }
    patch.role = role as UserRole;
  }
  return { patch };
}

function readParam(req: Request, key: string): string | undefined {
  const v = (req.params as Record<string, string | string[] | undefined>)[key];
  if (typeof v === 'string' && v.length > 0) return v;
  return undefined;
}

/**
 * Answer 400 when `password` breaks the shared policy (auth/passwordPolicy.ts,
 * ADR 0396) for the account `subject` and report whether it did. One code per
 * reason: `admin_users.password_too_short`, `_too_long`, `_common`,
 * `_contains_identifier`. Sign-in refuses anything over the maximum, so a
 * longer password would be stored and never work.
 */
function refusePassword(
  res: Response,
  policy: PasswordPolicy,
  password: string,
  subject: PasswordSubject,
): boolean {
  const violation = policy.check(password, subject);
  if (violation === null) return false;
  res.status(400).json({
    code: `admin_users.password_${violation}`,
    message: describePasswordViolation(violation, policy),
    ...passwordLengthLimits(policy),
  });
  return true;
}

/** Make the device cookies re-read `user` at once (§10m), under its device key. */
function forgetDevices(deps: AdminUsersDeps, user: UserRecord): void {
  const deviceKey = loginDeviceAccountKey(user.provider, user.email);
  if (deviceKey !== undefined) deps.loginDevices?.forget(deviceKey);
}

function parseIntQuery(value: unknown, fallback: number): number {
  if (typeof value !== 'string') return fallback;
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * Resolve "is the session-holder the same human as the target row?".
 * Session claims store provider + sub (= providerUserId), so we look up
 * the actor's row and compare ids. Returns false on lookup failure to
 * avoid blocking an admin from acting on others when their own row is
 * orphaned (shouldn't happen, but the safe-default is "let the action
 * through, audit will catch surprise").
 */
async function isActingOnSelf(
  req: Request,
  target: UserRecord,
  store: UserStore,
): Promise<boolean> {
  const claims = sessionOf(req);
  if (!claims) return false;
  const actor = await store.findByProviderUserId(claims.provider, claims.sub);
  return actor?.id === target.id;
}
