/**
 * What a model may read of an answer the privacy shield rendered.
 *
 * A `v4_render_answer` turn delivers a text the server materialized from the
 * turn's interned tool results: it holds the values of `sensitive-masked`
 * columns, which the turn's model never saw. A channel that keeps its own
 * chat history stores that delivered text and hands it back, as a replayed
 * answer (`ChatTurnInput.priorTurns`) or as the previous exchange of a topic
 * classification. The free-text mask a replayed answer gets detects identity
 * shapes, names and administrator terms; it keeps dates, amounts, titles,
 * URLs and excerpts. So the replay would show a later model what the digest
 * hid from the model of the turn that fetched it.
 *
 * The kernel therefore remembers, for every rendered answer it hands out, the
 * same answer as the model may see it (`PrivacyRenderedAnswer.modelText`:
 * prose, labels and clear cells, every masked cell as `[masked]`), and puts
 * that in place of the delivered text wherever a channel hands the text back.
 * Recognition is by content: the delivered text as a whole, wherever it
 * stands in the replayed answer, and else line by line, so text a channel
 * puts before, after or between the lines does not defeat it.
 *
 * In memory, like the chat histories of the channels that replay: both end
 * with the process. Bounded per chat and over all chats, oldest dropped
 * first.
 */

/** The placeholder a masked cell carries in a model view (the shield's `[masked]`). */
const MASKED_CELL = '[masked]';

/**
 * The model view of a rendered answer whose provider reports none
 * (`modelText` absent): the prose its model wrote, when the provider reports
 * that, and this line for the rows. Kernel prose, data-free.
 */
export const RENDERED_ANSWER_ROWS_WITHHELD =
  '[Der Server hat an dieser Stelle Daten für den Nutzer dargestellt; die Werte liegen dir nicht vor.]';

/** One rendered answer: the text the channel got and what a model may read of it. */
interface RenderedAnswerView {
  readonly delivered: string;
  readonly modelView: string;
  /**
   * Lines of `delivered` the model view does not hold — the lines that carry
   * a value the shield kept from the model — each with the line that stands
   * in its place.
   */
  readonly valueLines: ReadonlyMap<string, string>;
}

export interface RenderedAnswerReplayOptions {
  /** Rendered answers kept per chat. Defaults to 20. */
  readonly maxPerScope?: number;
  /** Chats kept. The one written longest ago is dropped first. Defaults to 1000. */
  readonly maxScopes?: number;
}

/** What {@link RenderedAnswerReplay.modelViewOf} returns. */
export interface ReplayedAnswerModelView {
  readonly text: string;
  /** A rendered answer was recognized and replaced. */
  readonly replaced: boolean;
}

function valueLinesOf(delivered: string, modelView: string): ReadonlyMap<string, string> {
  const deliveredLines = delivered.split('\n');
  const modelLines = modelView.split('\n');
  const known = new Set(modelLines.map((line) => line.trim()));
  // The same render function wrote both texts, so line n of one stands for
  // line n of the other, unless a cell held a line break.
  const aligned = deliveredLines.length === modelLines.length;
  const lines = new Map<string, string>();
  deliveredLines.forEach((line, i) => {
    const key = line.trim();
    if (key.length === 0 || known.has(key)) return;
    lines.set(key, aligned ? (modelLines[i] ?? MASKED_CELL) : MASKED_CELL);
  });
  return lines;
}

export class RenderedAnswerReplay {
  readonly #maxPerScope: number;
  readonly #maxScopes: number;
  /** Insertion order is age: a chat that is written to moves to the end. */
  readonly #scopes = new Map<string, RenderedAnswerView[]>();

  constructor(opts: RenderedAnswerReplayOptions = {}) {
    this.#maxPerScope = opts.maxPerScope ?? 20;
    this.#maxScopes = opts.maxScopes ?? 1000;
  }

  /**
   * Keep the model view of a rendered answer handed out in `scope`.
   * `delivered` is the answer as the turn returns it. Nothing is kept when
   * both texts are the same: then the answer holds no value the model did not
   * see.
   */
  remember(scope: string, delivered: string, modelView: string): void {
    const text = delivered.trim();
    const view = modelView.trim();
    if (scope.length === 0 || text.length === 0 || text === view) return;
    const kept = (this.#scopes.get(scope) ?? []).filter((entry) => entry.delivered !== text);
    kept.push({ delivered: text, modelView: view, valueLines: valueLinesOf(text, view) });
    if (kept.length > this.#maxPerScope) kept.splice(0, kept.length - this.#maxPerScope);
    this.#scopes.delete(scope);
    this.#scopes.set(scope, kept);
    while (this.#scopes.size > this.#maxScopes) {
      const oldest = this.#scopes.keys().next();
      if (oldest.done === true) break;
      this.#scopes.delete(oldest.value);
    }
  }

  /**
   * `answer` with every rendered answer in it replaced by its model view.
   * With a `scope`, the rendered answers of that chat are looked for; without
   * one (a caller that knows no chat), those of every chat.
   */
  modelViewOf(answer: string, scope?: string): ReplayedAnswerModelView {
    const views =
      scope !== undefined ? (this.#scopes.get(scope) ?? []) : [...this.#scopes.values()].flat();
    if (views.length === 0 || answer.length === 0) return { text: answer, replaced: false };
    let text = answer;
    // Longest first: a rendered answer that is part of another must not
    // break the longer one apart before it is found.
    const ordered = [...views].sort((a, b) => b.delivered.length - a.delivered.length);
    for (const view of ordered) {
      if (text.includes(view.delivered)) text = text.split(view.delivered).join(view.modelView);
    }
    // What is left of a rendered answer the channel changed: its value lines.
    const valueLines = new Map<string, string>();
    for (const view of ordered) {
      for (const [line, stand] of view.valueLines) {
        if (!valueLines.has(line)) valueLines.set(line, stand);
      }
    }
    if (valueLines.size > 0) {
      text = text
        .split('\n')
        .map((line) => valueLines.get(line.trim()) ?? line)
        .join('\n');
    }
    return { text, replaced: text !== answer };
  }

  /** Forget everything (tests). */
  clear(): void {
    this.#scopes.clear();
  }
}

/** The process-wide record: every runtime of the kernel writes it, every replay reads it. */
export const renderedAnswerReplay = new RenderedAnswerReplay();
