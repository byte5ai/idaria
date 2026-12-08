/**
 * ADR-0433 — the `[attachments-info]` block a channel appends to a message
 * that carries stored uploads, in one place: its builder, the kernel's
 * removal for agents that keep uploads from their model, and the one-line
 * placeholder that takes its place.
 *
 * The block is appended at the END of the message (`\n---\n[attachments-info] …`).
 * The removal cuts exactly that tail and only when the files it names are
 * files the adapter stated as structured data (ADR-0178): a block a person
 * typed is the person's text and stays.
 */

import type { StoredTurnAttachment } from './chatAgent.js';

/** The marker line every builder of the block starts with. */
export const ATTACHMENTS_INFO_MARKER = '[attachments-info]';

const BLOCK_START = `\n---\n${ATTACHMENTS_INFO_MARKER} `;
const STORAGE_KEY_RE = /storage_key=(\S+)/g;

/**
 * The block for `stored` (empty string without files). Channels and the
 * web-chat route use this builder, so the kernel removes one thing.
 */
export function attachmentsInfoBlock(stored: readonly StoredTurnAttachment[]): string {
  if (stored.length === 0) return '';
  const lines = [
    '',
    '---',
    `${ATTACHMENTS_INFO_MARKER} ${String(stored.length)} Datei(en) in diesem Turn hochgeladen + persistiert:`,
  ];
  for (const a of stored) {
    const size = typeof a.sizeBytes === 'number' ? `, ${String(Math.round(a.sizeBytes / 1024))} KB` : '';
    lines.push(`- ${a.fileName} (${a.contentType}${size}) · storage_key=${a.storageKey}`);
  }
  return lines.join('\n');
}

/**
 * `text` without the trailing `[attachments-info]` block, when every
 * storage key the block names is in `statedKeys` (the files the adapter
 * stated for this message). `statedKeys === 'builder-shape'` (earlier turns,
 * whose stated files the kernel no longer has) cuts a block that names at
 * least one storage key. Otherwise `text` is returned unchanged.
 */
export function stripAttachmentsInfoBlock(text: string, statedKeys: ReadonlySet<string> | 'builder-shape'): string {
  const at = text.lastIndexOf(BLOCK_START);
  if (at < 0) return text;
  const tail = text.slice(at);
  const keys = [...tail.matchAll(STORAGE_KEY_RE)].map((m) => m[1] ?? '');
  if (keys.length === 0) return text;
  if (statedKeys !== 'builder-shape' && !keys.every((key) => statedKeys.has(key))) return text;
  return text.slice(0, at).replace(/\s+$/, '');
}

/** One file of a message, as the placeholder describes it. */
export interface UploadPlaceholderFile {
  readonly mediaType?: string;
  readonly sizeBytes?: number;
}

/**
 * ADR-0433 — the lines that stand for a message's files when the agent keeps
 * uploads from its model: `[file received: #<n>, <media type>, <size>]`. No
 * file name, no key, no URL.
 */
export function uploadPlaceholderLines(files: readonly UploadPlaceholderFile[]): string[] {
  return files.map((file, index) => {
    const type = typeof file.mediaType === 'string' && file.mediaType.trim() !== '' ? file.mediaType.trim() : 'unknown type';
    const size =
      typeof file.sizeBytes === 'number' && Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0
        ? `${String(Math.max(1, Math.round(file.sizeBytes / 1024)))} KB`
        : 'size unknown';
    return `[file received: #${String(index + 1)}, ${type}, ${size}]`;
  });
}
