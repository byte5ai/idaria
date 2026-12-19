import { inspect } from 'node:util';

import { z } from 'zod';
import {
  ALLOWED_DIAGRAM_KINDS,
  DiagramRenderError,
  DiagramRenderTooLargeError,
  DiagramSourceTooLargeError,
  UnsupportedDiagramKindError,
  type DiagramKind,
  type RenderInput,
  type RenderOutput,
} from './types.js';
import type { DiagramService } from './diagramService.js';
import { PerTurnBuffer } from './perTurnBuffer.js';
import { withVegaNumberLocale } from './vegaNumberLocale.js';
import {
  compatToolErrorFromException,
  hostToolErrorHelpers,
  legacyHostToolError,
  type ToolErrorHelpers,
} from './toolErrorCompat.js';

/**
 * Subset of the kernel MemoryStore interface the DiagramTool relies on for
 * the brand-logo auto-lookup. Declared locally so the package stays free of
 * `../memory/store.js` imports — structurally compatible with the kernel's
 * FilesystemMemoryStore that gets injected via `ctx.services.get('memoryStore')`.
 */
export interface DiagramBrandMemory {
  fileExists(path: string): Promise<boolean>;
  readFile(path: string): Promise<string>;
}

const BRAND_LOGO_PLACEHOLDER = 'brand://logo';
const BRAND_LOGO_MEMORY_PATH = '/memories/_brand/logo.md';

/**
 * The full error for the server log: message, stack, own fields (`status`,
 * `body`) and the cause chain. Never throws — it runs inside a catch block.
 */
function formatForLog(err: unknown): string {
  try {
    return inspect(err, { depth: 4, breakLength: Infinity });
  } catch {
    return '[unprintable error]';
  }
}

/** True for an HTTP status that says the renderer refused this source
 *  (a syntax error, a size limit) rather than being unavailable. */
function rejectsTheSource(status: number | undefined): boolean {
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

const DiagramInputSchema = z.object({
  kind: z.enum(ALLOWED_DIAGRAM_KINDS),
  source: z.string().min(1, 'source must be non-empty'),
  title: z.string().max(200).optional(),
  locale: z.string().min(2).max(35).optional(),
  // Snake-case in the tool schema, camelCase in the RenderInput.
  brand_logo_storage_key: z.string().min(1).max(400).optional(),
});

export const DIAGRAM_TOOL_NAME = 'render_diagram';

/**
 * Tool spec exposed to Claude. Mirrors the shape of `knowledgeGraphToolSpec`
 * (handwritten JSON schema rather than auto-derived from Zod) so the Anthropic
 * SDK sees exactly the keys the Messages API expects.
 */
export const diagramToolSpec = {
  name: DIAGRAM_TOOL_NAME,
  description:
    'Rendere ein Diagramm als PNG. Das Bild wird der Antwort automatisch als Anhang beigefügt; jeder Kanal (Web-Chat, Teams, Telegram) zeigt es von dort. Schreibe die URL aus dem Ergebnis nie in den Antworttext, weder als Link noch als Markdown-Bild (`![…](…)`), sonst erscheint das Bild doppelt; ein kurzer Satz wie "Hier das Diagramm:" genügt. Nutze dieses Tool bei Visualisierungs-Wünschen (Flow, Ablauf, Org-Chart, Sequenz, Klasse, State, Abhängigkeiten) oder wenn Fachagent-Daten als Bild klarer werden (z.B. Umsatz-Chart, Top-Kunden-Balken).\n\nWähle `kind`:\n- `mermaid`: Flow/Sequenz/State/Gantt/Class/ER.\n- `graphviz`: dichte gerichtete Graphen, Abhängigkeits-Bäume.\n- `plantuml`: klassische UML (Sequence, Component, Deployment).\n- `vegalite`: **quantitative Charts** — Bar/Line/Pie/Scatter/Area aus tabellarischen Daten. Nutze das, wenn du Zahlen aus einem Fachagenten visualisierst (Umsatz-pro-Monat, Top-Kunden-Balken, Verteilungen, Zeitreihen). Die `source` ist ein kompletter Vega-Lite-JSON-Spec als String (beginnend mit `{"$schema":"https://vega.github.io/schema/vega-lite/v5.json",...}`). Encode deine Daten inline in `data.values`. Übergib bei `vegalite` immer `locale` mit der Sprache deiner Antwort (z.B. `de`), damit Zahlen im Chart wie im Antworttext formatiert sind ("182.000" statt "182,000").\n\nDie `source` ist der rohe Diagramm-Text im jeweiligen Format (kein Code-Fence, kein Markdown-Wrapper). Halte Quellen unter 1 MB.\n\n**Brand-Asset-Einbettung (Logo):** Wenn der User "mit Branding", "mit unserem Logo" oder "mit Corporate Design" anfragt UND `/memories/_brand/logo.md` existiert, schreibe in die `source` den Platzhalter-URL `brand://logo` (z.B. Vega-Lite: `{"mark":"image","encoding":{"url":{"value":"brand://logo"}, ...}}`; Graphviz: `node [image="brand://logo"]`) UND übergib den `storage_key` aus der Memory-Datei als Parameter `brand_logo_storage_key`. Der Kernel fetcht das Logo intern aus Tigris und base64-inlined es in den Spec BEVOR Kroki ihn bekommt — so umgeht der Renderer sein Public-Egress-Limit. Ohne den Parameter bleibt `brand://logo` ungeändert und Kroki rendert die Bild-Stelle als Fehlbild.',
  input_schema: {
    type: 'object' as const,
    properties: {
      kind: {
        type: 'string',
        enum: [...ALLOWED_DIAGRAM_KINDS],
        description: 'Diagramm-Format.',
      },
      source: {
        type: 'string',
        description:
          'Roher Diagramm-Quelltext im gewählten Format. Für Mermaid keine ```mermaid-Fences. Für `vegalite` ein vollständiges Vega-Lite-JSON als String mit `$schema` und `data.values`.',
      },
      title: {
        type: 'string',
        description: 'Optionaler Titel für die Bild-Alt-Texts (für Screenreader).',
      },
      locale: {
        type: 'string',
        description:
          'Sprache der Antwort als BCP-47-Tag, z.B. `de`, `en`, `de-CH`. Bei `vegalite` bestimmt sie Dezimal- und Tausendertrennzeichen der Zahlen im Chart; ohne sie gilt das englische Format. Ein `config.locale.number` in der `source` hat Vorrang. Andere Formate ignorieren den Parameter.',
      },
      brand_logo_storage_key: {
        type: 'string',
        description:
          'Optional. Tigris-Storage-Key des Firmenlogos (aus `/memories/_brand/logo.md`). Setz dies, wenn deine `source` den Platzhalter `brand://logo` enthält — der Kernel lädt das Logo und base64-inlined es. Nur Keys mit Präfix `teams-attachments/` werden akzeptiert.',
      },
    },
    required: ['kind', 'source'],
  },
};

/**
 * Agent-runtime-side wrapper around the DiagramService. Follows the exact
 * shape of `KnowledgeGraphTool` (class with a string-returning `handle`) so
 * the agent runtime can dispatch it alongside the memory + graph tools without
 * a special-case code path.
 *
 * Returns a compact JSON object: `{ url, kind, cacheHit, title? }`. The URL
 * is for a caller that gets no attachment (the public MCP endpoint); in a
 * chat turn the full RenderOutput surfaces via {@link DiagramTool.takeRenders}
 * so the agent runtime attaches the image itself, and the kernel removes a
 * copy of the URL from the answer text.
 *
 * #1961 (ADR-0177): one instance serves every turn, so renders are filed under
 * the id of the turn that made them and drained per turn — never handed to
 * whichever concurrent turn finishes first. Two renders in one turn give two.
 */
export class DiagramTool {
  private readonly renders = new PerTurnBuffer<RenderOutput>();

  constructor(
    private readonly service: DiagramService,
    /**
     * Optional. When set, the tool auto-reads `/memories/_brand/logo.md`
     * whenever the Vega-Lite/Graphviz/PlantUML spec references
     * `brand://logo` but Claude forgot to pass `brand_logo_storage_key`.
     * This makes logo embedding robust against prompt-compliance slips.
     */
    private readonly memoryStore?: DiagramBrandMemory | (() => DiagramBrandMemory | undefined),
    private readonly log: (msg: string) => void = (msg) => {
      console.error(msg);
    },
    /** The host's tool-error helpers; `null` on a host before plugin-api 1.20.0. */
    private readonly toolErrorHelpers: ToolErrorHelpers | null = hostToolErrorHelpers,
    /** The id of the turn this call runs in (kernel `turnContext`), read at
     *  call time; undefined outside a turn. */
    private readonly currentTurnId: () => string | undefined = () => undefined,
  ) {}

  /**
   * `callSequence` is the place of this call among the turn's tool calls
   * (`NativeToolCallContext.callSequence`); the turn's renders are handed out
   * in that order.
   */
  async handle(input: unknown, callSequence?: number): Promise<string> {
    const parsed = DiagramInputSchema.safeParse(input);
    if (!parsed.success) {
      return `Error: invalid diagram input — ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`;
    }

    try {
      const { brand_logo_storage_key, locale, ...rest } = parsed.data;
      const renderInput: RenderInput = {
        ...rest,
        ...(locale && rest.kind === 'vegalite'
          ? { source: withVegaNumberLocale(rest.source, locale) }
          : {}),
        ...(brand_logo_storage_key
          ? { brandLogoStorageKey: brand_logo_storage_key }
          : {}),
      };

      // Auto-lookup: if the spec uses the `brand://logo` placeholder but
      // Claude didn't pass the storage key, fetch it from the brand
      // memory-file ourselves. Keeps the logo flow working even when the
      // agent runtime's §13 compliance slips (happens especially right
      // after a prompt update while the cache is still warm).
      if (
        !renderInput.brandLogoStorageKey &&
        renderInput.source.includes(BRAND_LOGO_PLACEHOLDER) &&
        this.memoryStore
      ) {
        const key = await this.lookupBrandLogoKey();
        if (key) {
          renderInput.brandLogoStorageKey = key;
          this.log(
            `[diagram-tool] auto-injected brand_logo_storage_key from memory key=…${key.slice(-32)}`,
          );
        }
      }

      const output = await this.service.render(renderInput);
      this.renders.push(this.currentTurnId(), output, callSequence);
      return JSON.stringify({
        kind: output.kind,
        url: output.url,
        cacheHit: output.cacheHit,
        ...(output.title ? { title: output.title } : {}),
      });
    } catch (err) {
      if (
        err instanceof UnsupportedDiagramKindError ||
        err instanceof DiagramSourceTooLargeError ||
        err instanceof DiagramRenderTooLargeError
      ) {
        return `Error: ${err.message}`;
      }
      if (err instanceof DiagramRenderError) {
        return this.rendererFailure(parsed.data.kind, err);
      }
      // An exception this tool did not author (storage, memory lookup, a
      // bug): its text is withheld from the model and logged in full.
      return compatToolErrorFromException(this.toolErrorHelpers, DIAGRAM_TOOL_NAME, err, {
        site: 'diagrams',
        log: (line, e) => {
          this.logError(line, e);
        },
      });
    }
  }

  /** A log line followed by the full error, as {@link formatForLog} prints it. */
  private logError(line: string, err: unknown): void {
    this.log(`${line} ${formatForLog(err)}`);
  }

  /**
   * The renderer failed. The model reads only what this tool writes itself:
   * the kind, the HTTP status and what that status means for the next call.
   * The error's text and its upstream detail go to the log under the
   * notice's ref: `body` quotes the diagram source back (and the source can
   * carry values restored for this call), `cause` is a transport exception.
   * The message is not echoed either — a KrokiClient implemented elsewhere
   * may still fold foreign text into it. On a host without the tool-error
   * helpers (plugin-api < 1.20.0) the answer is the fixed
   * {@link legacyHostToolError} text instead.
   */
  private rendererFailure(kind: DiagramKind, err: DiagramRenderError): string {
    if (this.toolErrorHelpers === null) {
      return legacyHostToolError(DIAGRAM_TOOL_NAME, err, {
        site: 'diagrams',
        log: (line, e) => {
          this.logError(line, e);
        },
      });
    }
    const ref = this.toolErrorHelpers.newToolErrorRef();
    this.log(
      `[diagrams:${DIAGRAM_TOOL_NAME}] renderer failed (ref=${ref}) — error text withheld from the model: ${formatForLog(err)}`,
    );
    const status =
      typeof err.status === 'number' && Number.isInteger(err.status) ? err.status : undefined;
    const statusClause = status === undefined ? '' : ` with HTTP ${String(status)}`;
    const advice = rejectsTheSource(status)
      ? 'The renderer rejected the source: check its syntax for this kind and call again, or answer without the diagram.'
      : 'Try once more, or answer without the diagram.';
    return (
      `Error: upstream renderer failed for \`${kind}\`${statusClause} [ref ${ref}]. ` +
      'Its error text was withheld from the model; an administrator can find it in the server ' +
      `log under this ref. ${advice}`
    );
  }

  /**
   * Returns and forgets the successful renders of `turnId`, in call order.
   * Called once at the end of each turn (inside it); undefined when the turn
   * rendered nothing. Renders of other turns stay for their own drain.
   */
  takeRenders(turnId: string | undefined): RenderOutput[] | undefined {
    return this.renders.drain(turnId);
  }

  /**
   * Read `/memories/_brand/logo.md` and extract the `storage_key` field
   * from its YAML-ish frontmatter (simple `key: value` lines). Returns
   * undefined when the file is missing, unparseable, or the key has a
   * disallowed prefix (security: keep arbitrary-blob-fetch via the
   * `brand://logo` placeholder impossible).
   */
  private async lookupBrandLogoKey(): Promise<string | undefined> {
    // #1973 — an optional service is resolved at first use (ADR-0053): its
    // provider may activate after this plugin.
    const memory =
      typeof this.memoryStore === 'function' ? this.memoryStore() : this.memoryStore;
    if (!memory) return undefined;
    try {
      const exists = await memory.fileExists(BRAND_LOGO_MEMORY_PATH);
      if (!exists) return undefined;
      const content = await memory.readFile(BRAND_LOGO_MEMORY_PATH);
      // YAML frontmatter or bare `key: value` lines — both fine for our
      // simple schema. Tolerant of an optional leading "---" block.
      const match = /(^|\n)\s*storage_key\s*:\s*([^\n\r]+)/.exec(content);
      if (!match || !match[2]) return undefined;
      const rawKey = match[2].trim().replace(/^["']|["']$/g, '');
      if (!rawKey.startsWith('teams-attachments/')) {
        this.log(
          `[diagram-tool] brand-logo key in memory has disallowed prefix — ignoring key=${rawKey.slice(0, 40)}`,
        );
        return undefined;
      }
      return rawKey;
    } catch (err) {
      this.log(
        `[diagram-tool] brand-logo lookup FAIL: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }
}
