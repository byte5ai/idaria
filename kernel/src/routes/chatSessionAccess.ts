import type { Request } from 'express';
import type { ChatSession, ChatSessionStore } from '@idaria/orchestrator';
import { chatSessionOwnedBy, isCanonicalChatSessionId } from '@idaria/orchestrator';

import { sessionOf } from '../auth/requestIdentity.js';
import type { UserStore } from '../auth/userStore.js';

/**
 * #1762 (ADR-0180) — web chats belong to the account that created them.
 *
 * The owner key is the session's `sub`, the account's `providerUserId`
 * (local: the lower-cased e-mail; Entra: the IdP subject), not `users.id`:
 * present on every authenticated session, unlike `idaria_user_id`, and never
 * taken from the request body or a header. A request without one owns no chat.
 */
export function chatViewer(req: Request): string | undefined {
  const sub = sessionOf(req)?.sub;
  return typeof sub === 'string' && sub.length > 0 ? sub : undefined;
}

/**
 * The owner of chats written before #1762 (no `ownerUserId`): the instance's
 * only account, or `undefined` once there is more than one, which hides those
 * chats from everyone. Resolved per request, because an instance can grow a
 * second account at any time.
 */
export type LegacyChatOwner = () => Promise<string | undefined>;

/** Accounts at most this old are reused, so a list or a turn does not query the users table every time. */
const SOLE_ACCOUNT_CACHE_MS = 30_000;

/**
 * {@link LegacyChatOwner} from the users table: the account's
 * `providerUserId` (what its sessions carry as `sub`, see {@link chatViewer})
 * when the table holds exactly one. A failed lookup resolves to nobody (fail
 * closed). Takes the user store itself, so the kernel's wiring is the one
 * the tests run (#2845).
 */
export function soleAccountLegacyOwner(
  users: Pick<UserStore, 'list'>,
  now: () => number = Date.now,
): LegacyChatOwner {
  let cached: { at: number; owner: string | undefined } | undefined;
  return async () => {
    if (cached && now() - cached.at < SOLE_ACCOUNT_CACHE_MS) return cached.owner;
    try {
      // Every account counts, disabled ones too: a chat must not move to
      // whoever is left active. A page of 2 tells "one" from "more".
      const accounts = await users.list({ limit: 2 });
      const owner =
        accounts.length === 1 && accounts[0]?.status !== 'disabled' ? accounts[0]?.providerUserId : undefined;
      cached = { at: now(), owner };
      return owner;
    } catch (err) {
      console.warn(
        '[chat-sessions] could not resolve the owner of legacy chats, hiding them:',
        err instanceof Error ? err.message : err,
      );
      return undefined;
    }
  };
}

/** What {@link chatSessionUse} decides for a chat id. */
export type ChatSessionUse = 'ok' | 'not_found' | 'non_canonical_id' | 'deleted';

/**
 * May `req` use the chat `sessionId` (a turn, a steer, an agent command, an
 * upload)? `ok` when the caller owns the stored chat (an unreadable one
 * belongs to the legacy owner), or when no such chat is stored yet (the web
 * client PUTs it, or the turn itself creates it) and the id is canonical. A
 * chat of another account answers `not_found`, like a missing one. A chat the
 * caller deleted answers `deleted`, and one another account deleted
 * `not_found`: neither id is free for a new chat. A new chat
 * whose id is not lower case answers `non_canonical_id` (#2361, ADR-0330): its
 * transcripts and graph key would fold into the lower-case chat's.
 */
export async function chatSessionUse(
  req: Request,
  store: ChatSessionStore | undefined,
  sessionId: string,
  legacyOwner: LegacyChatOwner | undefined,
): Promise<ChatSessionUse> {
  let session: ChatSession | null;
  try {
    session = store ? await store.get(sessionId) : null;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    // An unreadable stored chat has no readable owner: it counts as a legacy
    // chat, as `saveFromClient` treats it, so only its resolved owner may use
    // it; everyone else gets `not_found` instead of a 500 (#2875).
    const viewer = chatViewer(req);
    return viewer !== undefined && viewer === (await legacyOwner?.()) ? 'ok' : 'not_found';
  }
  if (!session) {
    const deletion = store ? await store.deletionSeenBy(sessionId, chatViewer(req)) : null;
    if (deletion !== null) return deletion === 'deleted' ? 'deleted' : 'not_found';
    return isCanonicalChatSessionId(sessionId) ? 'ok' : 'non_canonical_id';
  }
  return chatSessionOwnedBy(session, chatViewer(req), await legacyOwner?.()) ? 'ok' : 'not_found';
}

/** The HTTP refusal for a {@link ChatSessionUse} other than `ok`. */
export function chatSessionRefusal(
  use: Exclude<ChatSessionUse, 'ok'>,
  sessionId: string,
): { readonly status: 400 | 404 | 410; readonly error: string; readonly message: string } {
  if (use === 'deleted') return { status: 410, ...chatDeletedAnswer(sessionId) };
  return use === 'not_found'
    ? { status: 404, error: 'not_found', message: `chat session ${sessionId} not found` }
    : { status: 400, error: 'non_canonical_id', message: 'a new chat session id must be lower case' };
}

/** The body of `410 chat_deleted`: a turn, a save or an upload for a chat its owner deleted. */
export function chatDeletedAnswer(sessionId: string): { readonly error: 'chat_deleted'; readonly message: string } {
  return { error: 'chat_deleted', message: `chat session ${sessionId} was deleted` };
}
