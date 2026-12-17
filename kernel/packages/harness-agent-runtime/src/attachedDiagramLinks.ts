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

/** Where a reference can begin: a Markdown image, a Markdown link, an http(s) URL. */
const REFERENCE_START = /!\[|\[|<?https?:\/\//;
/** A Markdown image or link that is not complete yet but still can be. */
const REFERENCE_PREFIX = /^!?\[[^\]\n]*(?:\](?:\(\s*<?[^\s()<>]*>?(?:\s+(?:"[^"\n]*"?\s*)?)?)?)?$/;
/** Openings a stream chunk can end in the middle of. */
const PARTIAL_STARTS = ['![', '<https://', '<http://', 'https://', 'http://'];
/** Text held back for one unfinished reference at most; longer is no reference. */
const MAX_HELD = 4096;

const sticky = (pattern: RegExp): RegExp => new RegExp(pattern.source, 'y');
const IMAGE_AT = sticky(MARKDOWN_IMAGE);
const LINK_AT = sticky(MARKDOWN_LINK);
const BARE_URL_AT = sticky(BARE_URL);
/** A character no bare URL holds: the first one after its start ends it. */
const URL_END = /[\s<>()[\]`]/;

/** Length of the longest end of `text` that is the unfinished start of a reference. */
function partialStartLength(text: string): number {
  for (let len = Math.min(text.length, 9); len > 0; len--) {
    const tail = text.slice(-len);
    if (PARTIAL_STARTS.some((start) => start.length > len && start.startsWith(tail))) return len;
  }
  return 0;
}

/**
 * The streamed preview of an answer, without the links to the turn's own
 * diagrams: the same references {@link withoutAttachedDiagramLinks} takes out
 * of the final answer leave the text deltas before they are sent. Text that
 * may still turn into such a reference (an open `![`, `[`, or a URL not yet
 * ended) is held back until the next chunks decide it; everything else passes
 * at once. Only the reference itself goes, the text around it is not tidied:
 * `done.answer` replaces the preview with the tidied answer.
 *
 * `diagrams` is asked only when a complete reference has to be decided, so a
 * turn whose text holds no link never looks at its attachments.
 */
export class DiagramLinkStreamFilter {
  #pending = '';

  constructor(private readonly diagrams: () => readonly AttachedDiagramLink[] | undefined) {}

  /** The part of the text so far that can be shown now. */
  push(delta: string): string {
    this.#pending += delta;
    return this.#release(false);
  }

  /** Everything still held back, decided as it stands: the text has ended. */
  flush(): string {
    return this.#release(true);
  }

  #attached(url: string): boolean {
    const key = linkKey(url);
    if (key === undefined) return false;
    // Asked each time: a render can land between two chunks.
    return (this.diagrams() ?? []).some((diagram) => linkKey(diagram.url) === key);
  }

  /** `text` without the bare URLs that name one of the diagrams, as the final pass treats a kept reference. */
  #withoutAttachedUrls(text: string): string {
    return text.replace(BARE_URL, (whole) => (this.#attached(whole) ? '' : whole));
  }

  #release(ended: boolean): string {
    let out = '';
    for (;;) {
      const start = this.#pending.search(REFERENCE_START);
      if (start < 0) {
        const keep = ended ? 0 : partialStartLength(this.#pending);
        out += this.#pending.slice(0, this.#pending.length - keep);
        this.#pending = this.#pending.slice(this.#pending.length - keep);
        return out;
      }
      out += this.#pending.slice(0, start);
      this.#pending = this.#pending.slice(start);
      const step = this.#decide(ended || this.#pending.length > MAX_HELD);
      if (step === undefined) return out;
      out += step.text;
      this.#pending = this.#pending.slice(step.consumed);
    }
  }

  /**
   * The reference `#pending` starts with: what to show for it and how much it
   * spans; undefined while it can still grow. Text that turns out to be no
   * reference passes one character at a time.
   */
  #decide(final: boolean): { readonly text: string; readonly consumed: number } | undefined {
    const text = this.#pending;
    const markdown = text.startsWith('[') || text.startsWith('![');
    if (markdown) {
      if (text.startsWith('[![')) {
        // An image inside a link label is decided first, as in the final pass.
        IMAGE_AT.lastIndex = 1;
        const inner = IMAGE_AT.exec(text);
        if (inner === null) {
          if (!final && REFERENCE_PREFIX.test(text.slice(1))) return undefined;
        } else if (this.#attached(inner[2]!)) {
          this.#pending = `[${text.slice(1 + inner[0].length)}`;
          return this.#decide(final);
        }
      }
      const pattern = text.startsWith('!') ? IMAGE_AT : LINK_AT;
      pattern.lastIndex = 0;
      const match = pattern.exec(text);
      if (match !== null) {
        const [whole, label, url] = match as unknown as [string, string, string];
        if (!this.#attached(url)) {
          const kept = /https?:\/\//.test(label) ? this.#withoutAttachedUrls(whole) : whole;
          return { text: kept, consumed: whole.length };
        }
        return { text: pattern === IMAGE_AT ? '' : this.#withoutAttachedUrls(label), consumed: whole.length };
      }
      if (!final && REFERENCE_PREFIX.test(text)) return undefined;
      return { text: text.charAt(0), consumed: 1 };
    }
    const ended = URL_END.test(text.slice(1));
    if (!final && !ended) return undefined;
    BARE_URL_AT.lastIndex = 0;
    const match = BARE_URL_AT.exec(text);
    if (match === null) return { text: text.charAt(0), consumed: 1 };
    const whole = match[0];
    return { text: this.#attached(whole) ? '' : whole, consumed: whole.length };
  }
}
