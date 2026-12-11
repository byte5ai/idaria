/**
 * The administrator is `admin` in code — the avatar path a stored web chat
 * carries moved with the administrator routes.
 *
 * An agent's answer in a web chat stores its speaker, and with it the
 * kernel's own avatar path (`speakerFor.ts`). Chats stored before the rename
 * carry the path under the former route prefix. That route is gone, and the
 * chat route keeps a speaker only with the current path on a save (a speaker
 * it cannot read is dropped), so an old chat would show a broken avatar and
 * then lose its speakers with the next save. The store therefore
 * moves the path: in what it returns, and for good in the one-time sweep of
 * the stored documents (`ChatSessionStore.sweepOne`).
 *
 * Only `messages[].speaker.avatarUrl` and
 * `messages[].contributions[].speaker.avatarUrl` are touched, and only when one starts
 * with the kernel's own former prefix; message text is never rewritten. This
 * is the single place the former prefix is spelled.
 */

const RETIRED_PREFIX = '/api/v1/operator/agents/';
const PREFIX = '/api/v1/admin/agents/';

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function movedSpeaker(speaker: unknown): unknown {
  if (!isRecord(speaker)) return speaker;
  const avatarUrl = speaker['avatarUrl'];
  if (typeof avatarUrl !== 'string' || !avatarUrl.startsWith(RETIRED_PREFIX)) return speaker;
  return { ...speaker, avatarUrl: `${PREFIX}${avatarUrl.slice(RETIRED_PREFIX.length)}` };
}

function movedMessage(message: unknown): unknown {
  if (!isRecord(message)) return message;
  const speaker = movedSpeaker(message['speaker']);
  // ADR-0379 — what consulted colleagues answered carries a speaker each.
  const before = message['contributions'];
  let contributions = before;
  if (Array.isArray(before)) {
    const next = before.map((c: unknown) => {
      if (!isRecord(c)) return c;
      const moved = movedSpeaker(c['speaker']);
      return moved === c['speaker'] ? c : { ...c, speaker: moved };
    });
    if (next.some((c, i) => c !== before[i])) contributions = next;
  }
  if (speaker === message['speaker'] && contributions === before) return message;
  return {
    ...message,
    ...(speaker === message['speaker'] ? {} : { speaker }),
    ...(contributions === before ? {} : { contributions }),
  };
}

/**
 * The session with every stored avatar path on the current route. Returns the
 * SAME object when nothing had to move, so a caller can tell by identity.
 */
export function moveRetiredAvatarPaths<T extends { messages?: unknown }>(session: T): T {
  const messages = session.messages;
  if (!Array.isArray(messages)) return session;
  let changed = false;
  const next = messages.map((message: unknown) => {
    const moved = movedMessage(message);
    if (moved !== message) changed = true;
    return moved;
  });
  return changed ? { ...session, messages: next } : session;
}
