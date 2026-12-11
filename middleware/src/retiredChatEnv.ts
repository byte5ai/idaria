/**
 * Wave R3 — environment variables that named the stored chat messages by the
 * former word, and that are gone.
 *
 * The kernel does not read them and does not alias them. A deployment that
 * still sets one would silently run on the defaults: a shorter retention it
 * had configured would become 30 days, and a deployment behind a transaction
 * pooler that had switched LISTEN off would open the listener again. Boot is
 * therefore refused with a message naming the variable to set instead.
 *
 * This is the single place the retired names are spelled.
 */

/** Retired environment variable → the variable that replaces it. */
export const RETIRED_CHAT_ENV: ReadonlyMap<string, string> = new Map([
  ['CONVERSATION_MESSAGES_GRACE_MS', 'CHAT_MESSAGES_GRACE_MS'],
  ['CONVERSATION_MESSAGES_MAX_AGE_DAYS', 'CHAT_MESSAGES_MAX_AGE_DAYS'],
  ['CONVERSATION_MESSAGES_PURGE_INTERVAL_MS', 'CHAT_MESSAGES_PURGE_INTERVAL_MS'],
  ['CONVERSATION_MESSAGES_LISTEN', 'CHAT_MESSAGES_LISTEN'],
  ['CONVERSATION_MESSAGES_RECONCILE_INTERVAL_MS', 'CHAT_MESSAGES_RECONCILE_INTERVAL_MS'],
]);

/**
 * One line per retired variable that is still set (`  - OLD: renamed to NEW …`),
 * in the format of the other configuration issues. Empty when none is set. A
 * variable set to the empty string counts as set: it is still in the
 * deployment's configuration and has to be removed there.
 */
export function retiredChatEnvIssues(env: Readonly<Record<string, string | undefined>>): string[] {
  const issues: string[] = [];
  for (const [retired, successor] of RETIRED_CHAT_ENV) {
    if (env[retired] !== undefined) {
      issues.push(`  - ${retired}: renamed to ${successor} (the place is called a chat). Set ${successor} and remove ${retired}`);
    }
  }
  return issues;
}
