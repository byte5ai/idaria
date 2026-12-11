/**
 * Wave R3 — stored plugin configuration that still carries a value named after
 * the former word for a chat.
 *
 * `ai_disclosure_frequency` of the agent runtime plugin had the value
 * `per_conversation`; it is `per_chat` now. The reader accepts only the three
 * current values, so an instance that had chosen the old one would silently
 * fall back to the channel default and mark fewer answers than its
 * administrator configured. The value is therefore moved once at boot, after
 * `installed.json` is loaded and before any plugin is bootstrapped. Idempotent:
 * a configuration that already carries the new value is left as it is.
 *
 * This is the single place the retired value is spelled outside the SQL
 * migration (core 0161 moves the same value in `agent_plugins.config`).
 */

/** The setup field whose enum value was renamed. */
export const CHAT_FREQUENCY_KEY = 'ai_disclosure_frequency';
export const RETIRED_CHAT_FREQUENCY = 'per_conversation';
export const CHAT_FREQUENCY = 'per_chat';

/** What the rewrite needs of the installed registry. */
export interface ChatStoredConfigRegistry {
  list(): ReadonlyArray<{ readonly id: string; readonly config: Record<string, unknown> }>;
  updateConfig(id: string, config: Record<string, unknown>): Promise<void>;
}

/**
 * Move the retired frequency value in every installed plugin's configuration.
 * Resolves to the ids that were rewritten (empty on every later boot).
 */
export async function rewriteChatStoredConfig(
  registry: ChatStoredConfigRegistry,
  log: (message: string) => void = () => undefined,
): Promise<string[]> {
  const rewritten: string[] = [];
  for (const entry of registry.list()) {
    if (entry.config[CHAT_FREQUENCY_KEY] !== RETIRED_CHAT_FREQUENCY) continue;
    await registry.updateConfig(entry.id, { ...entry.config, [CHAT_FREQUENCY_KEY]: CHAT_FREQUENCY });
    rewritten.push(entry.id);
    log(`[installed-registry] ${entry.id}: ${CHAT_FREQUENCY_KEY} '${RETIRED_CHAT_FREQUENCY}' was renamed to '${CHAT_FREQUENCY}'; the stored value was moved`);
  }
  return rewritten;
}
