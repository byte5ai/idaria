/**
 * AUT-43 — hides the web chats of a deleted account, keyed by its session
 * `sub` (`providerUserId`). The chats stay on disk, but no account, also no
 * later one with the same `sub`, lists or opens them again.
 */
import { ChatSessionStore } from '@idaria/orchestrator';
import type { MemoryStore } from '@idaria/plugin-api';

export interface UserChatsPort {
  /** Hides every chat `sub` owns; resolves to how many it hid. */
  retireChatsOf(sub: string): Promise<number>;
}

/**
 * The port the account routes use. It goes through the running agent
 * runtime's chat store when there is one, so the stamp is written under that
 * store's per-chat lock. Without one (no LLM key configured yet, or the agent
 * runtime re-activating) it writes the same chat tree through a store of its
 * own on the kernel's memory store, so a hide never waits for the runtime.
 */
export function accountChatsPort(
  runningStore: () => ChatSessionStore | undefined,
  memoryStore: MemoryStore,
): UserChatsPort {
  let ownStore: ChatSessionStore | undefined;
  return {
    retireChatsOf: async (sub) => {
      const store = runningStore() ?? (ownStore ??= new ChatSessionStore(memoryStore));
      return (await store.retireOwner(sub)).length;
    },
  };
}
