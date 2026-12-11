/**
 * Wave R3 — manifest names that said "conversation" and are gone.
 *
 * The place people and agents talk in is a chat (glossary). The kernel
 * services a plugin declares under `requires:`, `optional_requires:` or
 * `provides:` and the blueprint addition that asks for stored chat messages
 * were renamed with plugin-api 2.0.0. The kernel reads no alias: a manifest
 * that still names one is rejected by the loader, and upload, install and boot
 * say which name it is and what to write instead
 * (`retiredManifestNames.ts`, `package.retired_manifest_name`).
 *
 * This is the single place the retired manifest names of this rename are
 * spelled. Nothing here keeps an old name alive.
 */
import type { RenamedManifestWord } from './blueprintManifest.js';

/** Retired capability name (without its `@range`) → the name that replaces it. */
export const RENAMED_CHAT_CAPABILITIES: ReadonlyMap<string, string> = new Map([
  ['conversationMessages', 'chatMessages'],
  ['conversationSend', 'chatSend'],
  ['conversationRosters', 'chatRosters'],
  ['conversationEvents', 'chatEvents'],
  ['conversationContext', 'chatContext'],
  ['facilitatorConversations', 'facilitatorChats'],
]);

/** Retired value of the blueprint block's `adds` list → the value that replaces it. */
export const RENAMED_CHAT_ADDITIONS: ReadonlyMap<string, string> = new Map([['conversation_messages', 'chat_messages']]);

const CAPABILITY_FIELDS = ['requires', 'optional_requires', 'provides'] as const;
/** A manifest that still writes the block under its former name is refused for that name (`blueprintManifest.ts`). */
const ADDITION_BLOCKS = ['blueprint'] as const;

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
}

/**
 * The retired chat name a parsed manifest document still uses, if any: a
 * capability in one of the three capability lists, or a blueprint addition.
 */
export function renamedChatNameOf(manifest: unknown): RenamedManifestWord | undefined {
  const doc = asRecord(manifest);
  if (!doc) return undefined;
  for (const field of CAPABILITY_FIELDS) {
    const entries = doc[field];
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      if (typeof entry !== 'string') continue;
      const at = entry.indexOf('@');
      const name = (at === -1 ? entry : entry.slice(0, at)).trim();
      const renamedTo = RENAMED_CHAT_CAPABILITIES.get(name);
      if (renamedTo !== undefined) {
        return {
          field,
          name,
          renamedTo,
          message: `${field} names the service '${name}', which is called '${renamedTo}' since plugin-api 2.0.0: rename it in the manifest and in the code that reads it`,
        };
      }
    }
  }
  for (const block of ADDITION_BLOCKS) {
    const adds = asRecord(doc[block])?.['adds'];
    if (!Array.isArray(adds)) continue;
    for (const entry of adds) {
      const renamedTo = typeof entry === 'string' ? RENAMED_CHAT_ADDITIONS.get(entry) : undefined;
      if (renamedTo !== undefined) {
        return {
          field: `${block}.adds`,
          name: String(entry),
          renamedTo,
          message: `${block}.adds names '${String(entry)}', which is called '${renamedTo}' since plugin-api 2.0.0: rename it in the manifest`,
        };
      }
    }
  }
  return undefined;
}
