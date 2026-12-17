/**
 * Removes the links to a turn's own diagrams from its answer text.
 *
 * A diagram reaches the user as the turn's attachment: every channel renders
 * it from there, and only the attachment gets its expired link renewed. When
 * the model also writes the signed URL into the answer (a Markdown image, a
 * link or the bare URL), the user sees the image twice, or a stray link that
 * breaks once the signature expires. This pass takes those references out:
 * a Markdown image goes away, a link keeps its label, a bare URL goes away.
 *
 * Only a URL that names one of the given attachments counts. Two URLs name
 * the same attachment when their origin and path agree (percent-encoding
 * ignored); the query, which carries the expiry and the signature, does not
 * matter, so a link the model copied from an earlier render of the same
 * diagram counts too. Every other URL and all other text stay unchanged.
 */

/** The one field of a diagram attachment this pass reads. */
export interface AttachedDiagramLink {
  readonly url: string;
}

const MARKDOWN_IMAGE = /!\[([^\]\n]*)\]\(\s*<?([^\s()<>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
const MARKDOWN_LINK = /\[([^\]\n]*)\]\(\s*<?([^\s()<>]+)>?(?:\s+"[^"\n]*")?\s*\)/g;
/** A bare URL; sentence punctuation right after it stays with the text. */
const BARE_URL = /<?https?:\/\/[^\s<>()[\]`]*[^\s<>()[\]`.,;:!?'"]>?/g;
/** Stands where a reference was removed, so the tidy step touches only those spots. */
const GAP = '\uE000';
/** A gap with the blanks around it, and an inline-code span that held nothing but the gap. */
const GAP_RUN = /[ \t]*(?:`\uE000`|\uE000)(?:[ \t]|`\uE000`|\uE000)*/g;

/**
 * `text` with its gaps closed: a line that held nothing but removed
 * references goes away together with one of the blank lines around it, a gap
 * inside a line leaves at most one space. Lines without a gap stay as written.
 */
function closeGaps(text: string): string {
  const kept: string[] = [];
  let droppedLine = false;
  for (const line of text.split('\n')) {
    if (!line.includes(GAP)) {
      const blank = line.trim().length === 0;
      const previousBlank = kept.length === 0 || kept[kept.length - 1]!.trim().length === 0;
      if (!(droppedLine && blank && previousBlank)) kept.push(line);
      droppedLine = droppedLine && blank && previousBlank;
      continue;
    }
    const closed = line.replace(GAP_RUN, (run: string, offset: number) => {
      const next = line.charAt(offset + run.length);
      if (offset === 0 || next === '' || /^[.,;:!?)\]}]$/.test(next)) return '';
      return /[ \t]/.test(run) ? ' ' : '';
    });
    if (closed.trim().length > 0) {
      kept.push(closed);
      droppedLine = false;
      continue;
    }
    droppedLine = true;
  }
  while (droppedLine && kept.length > 0 && kept[kept.length - 1]!.trim().length === 0) kept.pop();
  return kept.join('\n');
}

/** Origin and path of `raw`, percent-decoded; undefined when it is no absolute http(s) URL. */
function linkKey(raw: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(raw.replace(/^<|>$/g, ''));
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined;
  let path = parsed.pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    // A malformed escape: compare the path as written.
  }
  return `${parsed.origin}${path}`;
}

/**
 * `answer` without Markdown images, links and bare URLs that point at one of
 * `diagrams`. Returns `answer` itself when there is nothing to remove. When
 * removing would leave no text at all, the answer becomes the alt text of the
 * first removed image, or stays as it was if that is empty too, so a channel
 * never has to send an empty message next to the image.
 */
export function withoutAttachedDiagramLinks(
  answer: string,
  diagrams: readonly AttachedDiagramLink[] | undefined,
): string {
  if (!diagrams?.length || answer.length === 0) return answer;
  const keys = new Set<string>();
  for (const diagram of diagrams) {
    const key = linkKey(diagram.url);
    if (key !== undefined) keys.add(key);
  }
  if (keys.size === 0) return answer;
  const attached = (url: string): boolean => {
    const key = linkKey(url);
    return key !== undefined && keys.has(key);
  };

  let changed = false;
  let firstAlt: string | undefined;
  let text = answer.replace(MARKDOWN_IMAGE, (whole, alt: string, url: string) => {
    if (!attached(url)) return whole;
    changed = true;
    firstAlt ??= alt.trim();
    return GAP;
  });
  text = text.replace(MARKDOWN_LINK, (whole, label: string, url: string) => {
    if (!attached(url)) return whole;
    changed = true;
    return label;
  });
  text = text.replace(BARE_URL, (whole) => {
    if (!attached(whole)) return whole;
    changed = true;
    return GAP;
  });
  if (!changed) return answer;

  const tidied = closeGaps(text);
  if (tidied.trim().length > 0) return tidied;
  return firstAlt !== undefined && firstAlt.length > 0 ? firstAlt : answer;
}
