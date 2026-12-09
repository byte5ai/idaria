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
const KEY_MARK = '· storage_key=';

/**
 * The storage key of one list line of the block. The builders write it after
 * the file name, so the LAST `· storage_key=` of the line is the key, also
 * when a sender put that text into the file name. `undefined` for other lines.
 */
function keyOfLine(line: string): string | undefined {
  if (!line.startsWith('- ')) return undefined;
  const at = line.lastIndexOf(KEY_MARK);
  if (at < 0) return undefined;
  const rest = line.slice(at + KEY_MARK.length);
  const end = rest.indexOf(' ·');
  const key = (end < 0 ? rest : rest.slice(0, end)).trim();
  return key === '' ? undefined : key;
}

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
    // One line per file: a line break in a sender's file name would start a
    // line of its own (a forged marker or list line moves the kernel's cut).
    const oneLine = (value: string): string => value.replace(/[\r\n\u2028\u2029]+/g, ' ');
    lines.push(`- ${oneLine(a.fileName)} (${oneLine(a.contentType)}${size}) · storage_key=${oneLine(a.storageKey)}`);
  }
  return lines.join('\n');
}

/**
 * `text` without the trailing `[attachments-info]` block, when every
 * storage key the block names is in `statedKeys` (the files the adapter
 * stated for this message). `statedKeys === 'builder-shape'` (earlier turns,
 * whose stated files the kernel no longer has) cuts a block that names at
 * least one storage key. Otherwise `text` is returned unchanged.
 *
 * Both builders append the block as the last part of the message (the Teams
 * copy with a paragraph after the list), so the cut runs from the block's
 * start to the end of the message. Only the last block is cut; line breaks
 * are `\n` as the builders write them.
 */
export function stripAttachmentsInfoBlock(text: string, statedKeys: ReadonlySet<string> | 'builder-shape'): string {
  const at = text.lastIndexOf(BLOCK_START);
  if (at < 0) return text;
  const keys = text
    .slice(at)
    .split('\n')
    .map(keyOfLine)
    .filter((key): key is string => key !== undefined);
  if (keys.length === 0) return text;
  if (statedKeys !== 'builder-shape' && !keys.every((key) => statedKeys.has(key))) return text;
  return text.slice(0, at).replace(/\s+$/, '');
}

const MEDIA_TYPE_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;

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
    // Only a real media type is quoted: the field is the channel's text.
    const stated = typeof file.mediaType === 'string' ? file.mediaType.trim().toLowerCase() : '';
    const type = MEDIA_TYPE_RE.test(stated) ? stated : 'unknown type';
    const size =
      typeof file.sizeBytes === 'number' && Number.isFinite(file.sizeBytes) && file.sizeBytes >= 0
        ? `${String(Math.max(1, Math.round(file.sizeBytes / 1024)))} KB`
        : 'size unknown';
    return `[file received: #${String(index + 1)}, ${type}, ${size}]`;
  });
}
