import { z } from 'zod';
import {
  currentEmbeddingClient,
  type EmbeddingClientSource,
} from '@idaria/embeddings';
import { formatRecallTime } from '@idaria/orchestrator-extras';
import {
  scopeBelongsToAgent,
  type KnowledgeGraph,
  type SessionSummary,
  type SessionView,
} from '@idaria/plugin-api';
import { knowledgeGraphRefsOfValue } from './knowledgeGraphRefs.js';
import { currentTurnIsShielded } from './turnProtection.js';
import { stripRuntimeNotes } from './userFacingAnswer.js';
import { turnContext } from './turnContext.js';

const KnowledgeGraphInputSchema = z.object({
  query: z.enum([
    'stats',
    'list_sessions',
    'find_entity',
    'session_summary',
    'search_turns',
    'search_turns_semantic',
  ]),
  /** Substring match against displayName (case-insensitive). Used by `find_entity`. */
  name_contains: z.string().min(1).max(200).optional(),
  /** Restrict entity search to one model (e.g. `hr.employee`). Used by `find_entity`. */
  model: z.string().min(1).max(120).optional(),
  /** Session scope to summarise. Used by `session_summary`. */
  scope: z.string().min(1).max(200).optional(),
  /** Free-text query for `search_turns` (FTS) and `search_turns_semantic`
   *  (embedding cosine). Keep short — 2–8 words works best. */
  text: z.string().min(1).max(500).optional(),
  /** Cap on items returned for list-style queries. Default 20, max 100. */
  limit: z.number().int().min(1).max(100).default(20),
});

export const KNOWLEDGE_GRAPH_TOOL_NAME = 'query_knowledge_graph';

export const knowledgeGraphToolSpec = {
  name: KNOWLEDGE_GRAPH_TOOL_NAME,
  description:
    'Read-only lookup against the kernel\'s local knowledge graph of past sessions, turns, and the integration entities they touched. Use BEFORE delegating to a helper when the user references prior work ("wie bei Müller letztens", "die Diskussion über Projekt X", "das gleiche wie gestern"). Queries:\n- `stats`: node/edge counts.\n- `list_sessions`: recent sessions with counts.\n- `find_entity`: entities by `name_contains` and/or `model`, plus turns that mentioned them. Use for "wer ist …" / "haben wir Kunde X" questions.\n- `session_summary`: turns in one scope with captured entities.\n- **`search_turns`**: full-text search across ALL past turn bodies (userMessage + assistantAnswer). Use for topical questions like "haben wir schon mal über Mahnwesen gesprochen?" — pass `text` with the keyword(s).\n- **`search_turns_semantic`**: embedding-based (cosine) search. Use for paraphrases / conceptual questions where exact keywords may not appear ("Rechnungsprobleme" ≈ "offene Posten", "Darlehen" ≈ "Kredit"). Pass `text`. More expensive than `search_turns`; prefer it when FTS returns nothing.\nA result that names citable sources carries a `citation` field: follow it in your answer.',
  input_schema: {
    type: 'object' as const,
    properties: {
      query: {
        type: 'string',
        enum: [
          'stats',
          'list_sessions',
          'find_entity',
          'session_summary',
          'search_turns',
          'search_turns_semantic',
        ],
      },
      name_contains: { type: 'string' },
      model: { type: 'string' },
      scope: { type: 'string' },
      text: { type: 'string' },
      limit: { type: 'integer' },
    },
    required: ['query'],
  },
};

/**
 * What one turn may see through this tool. Absent: the whole tenant graph, as
 * before. Neither variant ever degrades into "no restriction" — the `null`
 * forms mean the turn sees nothing.
 *
 *  - `restrictToScope` — `enforce-strict`: only the turn's own chat,
 *    by its graph scope (`<agentSlug>::<scope>`). `null` = no chat.
 *  - `audienceOwners` — `members`: only turns of this agent
 *    (`agentScopePrefix`) whose owners include everyone present. `null` = the
 *    room's audience is not known.
 *  - `userId` — `off` / `enforce` (#2204): only turns of this agent the user
 *    sent, plus the turn's own chat (`ownScope`) in full. `null` = no
 *    user, so nothing.
 */
export type KnowledgeGraphToolView =
  | { readonly restrictToScope: string | null }
  | { readonly audienceOwners: readonly string[] | null; readonly agentScopePrefix: string }
  | {
      readonly userId: string | null;
      readonly agentScopePrefix: string;
      readonly ownScope: string | null;
    };

const RESTRICTED_NOTE: Record<'chat' | 'members' | 'user', string> = {
  chat: 'context memory is enforce-strict: only this chat is visible',
  members: 'context memory is members: only knowledge everyone present owns is visible',
  user: "only this user's own chats with this agent are visible",
};

/** One turn's access to the graph, derived once from its view. */
export interface ToolAccess {
  /** Set when any restriction applies; reported back to the model. */
  readonly note?: string;
  /** The turn may see nothing at all. */
  readonly none: boolean;
  /** Pushed down into the backend's turn searches. */
  readonly searchOptions: {
    agentScopePrefix?: string;
    audienceOwners?: readonly string[];
    userId?: string;
  };
  /** Cheap scope pre-filter; the owner rule is applied by `readSession`. */
  scopeAllowed(scope: string): boolean;
  /** The session as this turn may see it, or null. */
  readSession(scope: string): Promise<SessionView | null>;
}

/**
 * One turn's access to the graph under a view: the scope pre-filter and the
 * session read the graph tool and the node filter (`graphNodeAccess.ts`) share.
 */
export function graphViewAccess(
  graph: Pick<KnowledgeGraph, 'getSession'>,
  view: KnowledgeGraphToolView | undefined,
): ToolAccess {
  if (view === undefined) {
    return {
      none: false,
      searchOptions: {},
      scopeAllowed: () => true,
      readSession: (scope) => graph.getSession(scope),
    };
  }
  if ('restrictToScope' in view) {
    const only = view.restrictToScope;
    // Exact match: the search pre-filter is a LIKE prefix, not equality.
    const allowed = (scope: string): boolean => only !== null && scope === only;
    return {
      note: RESTRICTED_NOTE.chat,
      none: only === null,
      searchOptions: only ? { agentScopePrefix: only } : {},
      scopeAllowed: allowed,
      readSession: async (scope) => (allowed(scope) ? graph.getSession(scope) : null),
    };
  }
  if ('userId' in view) {
    const { userId, agentScopePrefix: prefix, ownScope } = view;
    const allowed = (scope: string): boolean =>
      userId !== null && scopeBelongsToAgent(scope, prefix);
    return {
      note: RESTRICTED_NOTE.user,
      none: userId === null,
      searchOptions: userId ? { agentScopePrefix: prefix, userId } : {},
      scopeAllowed: allowed,
      readSession: async (scope) => {
        if (!allowed(scope) || !userId) return null;
        // The own chat reads in full, like recall's tail.
        return scope === ownScope
          ? graph.getSession(scope)
          : withoutTailOnlyTurns(await graph.getSession(scope, { userId }));
      },
    };
  }
  const audience = view.audienceOwners;
  const allowed = (scope: string): boolean =>
    audience !== null && scope.startsWith(view.agentScopePrefix);
  return {
    note: RESTRICTED_NOTE.members,
    none: audience === null,
    searchOptions: audience
      ? { agentScopePrefix: view.agentScopePrefix, audienceOwners: audience }
      : {},
    scopeAllowed: allowed,
    readSession: async (scope) =>
      allowed(scope) && audience
        ? withoutTailOnlyTurns(await graph.getSession(scope, { audienceOwners: audience }))
        : null,
  };
}

/**
 * Where the turn's own chat starts for this read: the graph scope of the chat
 * (`<agentSlug>::<scope>`) and the epoch ms of its last reset. The graph keeps
 * the earlier turns; the tool leaves them out of that chat, as recall does.
 */
export interface OwnChatHistoryStart {
  readonly scope: string;
  readonly startsAt: number;
}

/**
 * Whether a turn stamped `time` lies at or after `startsAt` (epoch ms). A time
 * that does not parse does not, so an unreadable stamp never carries a turn
 * across a reset.
 */
function writtenSince(time: unknown, startsAt: number): boolean {
  const at = typeof time === 'string' ? Date.parse(time) : Number.NaN;
  return Number.isFinite(at) && at >= startsAt;
}

/**
 * `access` with the turn's own chat starting at its reset: a session read of
 * that chat keeps only the turns written since, and is no session at all
 * when none was (like a fresh chat). Other chats read unchanged.
 */
function startingAtReset(
  access: ToolAccess,
  history: OwnChatHistoryStart | undefined,
): ToolAccess {
  if (history === undefined) return access;
  return {
    ...access,
    readSession: async (scope) => {
      const view = await access.readSession(scope);
      if (!view || scope !== history.scope) return view;
      const turns = view.turns.filter((t) => writtenSince(t.turn.props['time'], history.startsAt));
      if (turns.length === 0) return null;
      return turns.length === view.turns.length ? view : { ...view, turns };
    },
  };
}

/** How many hits of the reset chat a search reads before it drops the earlier ones. */
const RESET_CHAT_SEARCH_WINDOW = 50;

interface SearchHitLike {
  readonly scope: string;
  readonly time: string;
  readonly rank: number;
}

/**
 * A turn search with the turn's own chat starting at its reset. Without a
 * reset it is one search, filtered by scope. With one, the reset chat's
 * earlier turns must not take the slots of the limit: the other chats are
 * searched without that chat, the chat itself in a wider window of which only
 * the turns written since the reset stay, and both merge by rank (an absolute
 * score per turn, so the two lists compare).
 */
async function searchFromReset<H extends SearchHitLike>(
  run: (extra: { limit: number; excludeScope?: string; agentScopePrefix?: string }) => Promise<H[]>,
  limit: number,
  access: ToolAccess,
  history: OwnChatHistoryStart | undefined,
): Promise<H[]> {
  if (history === undefined) return (await run({ limit })).filter((h) => access.scopeAllowed(h.scope));
  const own = access.scopeAllowed(history.scope)
    ? (await run({ limit: RESET_CHAT_SEARCH_WINDOW, agentScopePrefix: history.scope })).filter(
        (h) => h.scope === history.scope && writtenSince(h.time, history.startsAt),
      )
    : [];
  const others = (await run({ limit, excludeScope: history.scope })).filter(
    (h) => h.scope !== history.scope && access.scopeAllowed(h.scope),
  );
  return [...own, ...others]
    .sort((a, b) => b.rank - a.rank || b.time.localeCompare(a.time))
    .slice(0, limit);
}

/**
 * #2582 / ADR-0428 — a tail-only turn belongs to its own chat (the
 * agent's automatic memory was off, or the capture filter kept it as
 * continuity only). Read from another chat it is left out, as
 * `graphNodeAccess` does for nodes and every turn search does.
 */
function withoutTailOnlyTurns(view: SessionView | null): SessionView | null {
  if (!view) return null;
  const turns = view.turns.filter((t) => t.turn.props['tailOnly'] !== true);
  return turns.length === view.turns.length ? view : { ...view, turns };
}

export class KnowledgeGraphTool {
  constructor(
    private readonly graph: KnowledgeGraph,
    /** #1815 / ADR-0194 — resolved per call: the active provider can be
     *  reactivated, switched or uninstalled while the agent runtime stays up. */
    private readonly embeddingSource?: EmbeddingClientSource,
  ) {}

  private access(
    view: KnowledgeGraphToolView | undefined,
    history: OwnChatHistoryStart | undefined,
  ): ToolAccess {
    return startingAtReset(graphViewAccess(this.graph, view), history);
  }

  /** Every session this turn may see, as it may see it. */
  private async visibleSessions(
    access: ToolAccess,
  ): Promise<Array<{ summary: SessionSummary; view: SessionView }>> {
    if (access.none) return [];
    const out: Array<{ summary: SessionSummary; view: SessionView }> = [];
    for (const summary of await this.graph.listSessions()) {
      if (!access.scopeAllowed(summary.scope)) continue;
      const view = await access.readSession(summary.scope);
      if (view) out.push({ summary, view });
    }
    return out;
  }

  /**
   * The tool's answer as the model reads it. A result that names citable
   * sources carries the citation rule beside them ({@link withCitationRule}).
   *
   * `history`: where the turn's own chat starts (its last reset). Its earlier
   * turns are left out of every query, as if they were never written.
   */
  async handle(
    input: unknown,
    view?: KnowledgeGraphToolView,
    history?: OwnChatHistoryStart,
  ): Promise<string> {
    const result = await this.answer(input, view, history);
    return typeof result === 'string' ? result : JSON.stringify(withCitationRule(result));
  }

  /**
   * Final text (an `Error:` line, or graph counts that name no source), or
   * the result object before the citation rule.
   */
  private async answer(
    input: unknown,
    view: KnowledgeGraphToolView | undefined,
    history: OwnChatHistoryStart | undefined,
  ): Promise<string | Record<string, unknown>> {
    const parsed = KnowledgeGraphInputSchema.safeParse(input);
    if (!parsed.success) {
      return `Error: invalid knowledge-graph input — ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`;
    }
    const args = parsed.data;
    const access = this.access(view, history);
    const noteField = access.note ? { restricted: access.note } : {};
    // The whole-graph answers (`stats`, `list_sessions`) count the reset
    // chat's earlier turns, so a bounded read counts the visible sessions.
    const countVisible = access.note !== undefined || history !== undefined;

    switch (args.query) {
      case 'stats': {
        if (countVisible) {
          const sessions = await this.visibleSessions(access);
          return {
            ...noteField,
            sessions: sessions.length,
            turns: sessions.reduce((n, s) => n + s.view.turns.length, 0),
          };
        }
        // Counts only: no source to cite, so it is final text already.
        return JSON.stringify(await this.graph.stats());
      }

      case 'list_sessions': {
        if (!countVisible) {
          const all = await this.graph.listSessions();
          return { sessions: all.slice(0, args.limit).map(sessionInTurnZone) };
        }
        // Counts and dates from the VISIBLE turns: the stored summary would
        // tell how much was said before or without the people present.
        const sessions = (await this.visibleSessions(access)).map(({ summary, view }) => {
          const times = view.turns.map((t) => String(t.turn.props['time'] ?? '')).sort();
          return sessionInTurnZone({
            ...summary,
            turnCount: view.turns.length,
            firstAt: times[0] ?? summary.firstAt,
            lastAt: times.at(-1) ?? summary.lastAt,
          });
        });
        return { sessions: sessions.slice(0, args.limit), ...noteField };
      }

      case 'find_entity': {
        if (!args.name_contains && !args.model) {
          return 'Error: find_entity requires at least one of `name_contains` or `model`.';
        }
        return this.findEntity(args.name_contains, args.model, args.limit, access);
      }

      case 'search_turns': {
        if (!args.text) {
          return 'Error: search_turns requires `text` (a keyword / phrase).';
        }
        if (access.none) {
          return { query: args.text, mode: 'fts', hits: [], ...noteField };
        }
        // Restricted: push the restriction down so the limit counts visible
        // turns, then re-check the scope (the prefix is a LIKE) and the
        // reset of the turn's own chat.
        const text = args.text;
        const hits = await searchFromReset(
          (extra) =>
            this.graph.searchTurns({
              query: text,
              ...access.searchOptions,
              ...shieldedSearch(),
              ...extra,
            }),
          Math.min(args.limit, 20),
          access,
          history,
        );
        return {
          query: args.text,
          mode: 'fts',
          hits: hits.map((h) => ({
            turnId: h.turnId,
            scope: h.scope,
            time: turnTime(h.time),
            rank: Number(h.rank.toFixed(3)),
            userMessage: truncateForOutput(h.userMessage, 240),
            assistantAnswer: truncateForOutput(stripRuntimeNotes(h.assistantAnswer), 480),
          })),
        };
      }

      case 'search_turns_semantic': {
        if (!args.text) {
          return 'Error: search_turns_semantic requires `text`.';
        }
        const embeddingClient = currentEmbeddingClient(this.embeddingSource);
        if (!embeddingClient) {
          return 'Error: embeddings not configured — use `search_turns` for keyword-based search instead.';
        }
        if (access.none) {
          return { query: args.text, mode: 'embedding', hits: [], ...noteField };
        }
        let vector: number[];
        try {
          vector = await embeddingClient.embed(args.text);
        } catch (err) {
          return `Error: embedding failed — ${err instanceof Error ? err.message : String(err)}. Retry with \`search_turns\` for FTS.`;
        }
        const hits = await searchFromReset(
          (extra) =>
            this.graph.searchTurnsByEmbedding({
              queryEmbedding: vector,
              minSimilarity: 0.25,
              ...access.searchOptions,
              ...shieldedSearch(),
              ...extra,
            }),
          Math.min(args.limit, 20),
          access,
          history,
        );
        return {
          query: args.text,
          mode: 'embedding',
          hits: hits.map((h) => ({
            turnId: h.turnId,
            scope: h.scope,
            time: turnTime(h.time),
            similarity: Number(h.rank.toFixed(3)),
            userMessage: truncateForOutput(h.userMessage, 240),
            assistantAnswer: truncateForOutput(stripRuntimeNotes(h.assistantAnswer), 480),
          })),
        };
      }

      case 'session_summary': {
        if (!args.scope) {
          return 'Error: session_summary requires `scope`.';
        }
        // A scope the turn may not see answers exactly like a missing one, so
        // the reply does not confirm that it exists.
        const session = await access.readSession(args.scope);
        if (!session) {
          return { scope: args.scope, error: 'not_found' };
        }
        // Compact representation — the helper doesn't need every prop.
        return {
          scope: args.scope,
          turns: session.turns.map((t) => ({
            // The citable source for this turn's content (`[ref:<turnId>]`).
            turnId: t.turn.id,
            time: turnTime(t.turn.props['time']),
            userMessage: t.turn.props['userMessage'],
            assistantAnswer: storedAnswerText(t.turn.props['assistantAnswer']),
            entities: t.entities.map((e) => ({
              type: e.type,
              id: e.id,
              model: e.props['model'],
              externalId: e.props['externalId'],
              displayName: e.props['displayName'],
            })),
          })),
        };
      }
    }
  }

  private async findEntity(
    nameContains: string | undefined,
    model: string | undefined,
    limit: number,
    access: ToolAccess,
  ): Promise<Record<string, unknown>> {
    // We don't have an index — walk the visible sessions, collect unique
    // entity nodes, then filter. Fine at the in-memory scale; a real backend
    // would push the predicate down to the store.
    const seen = new Map<string, { node: { id: string; type: string; props: Record<string, unknown> }; turns: string[] }>();
    for (const { view } of await this.visibleSessions(access)) {
      for (const t of view.turns) {
        for (const entity of t.entities) {
          const displayName = String(entity.props['displayName'] ?? '').toLowerCase();
          const entityModel = String(entity.props['model'] ?? '');
          if (nameContains && !displayName.includes(nameContains.toLowerCase())) continue;
          if (model && entityModel !== model) continue;
          const existing = seen.get(entity.id);
          if (existing) {
            existing.turns.push(String(t.turn.props['time'] ?? ''));
          } else {
            seen.set(entity.id, {
              node: {
                id: entity.id,
                type: entity.type,
                props: { ...entity.props },
              },
              turns: [String(t.turn.props['time'] ?? '')],
            });
          }
        }
      }
    }
    const entities = [...seen.values()]
      .sort((a, b) => b.turns.length - a.turns.length)
      .slice(0, limit)
      .map((hit) => ({
        id: hit.node.id,
        type: hit.node.type,
        model: hit.node.props['model'],
        externalId: hit.node.props['externalId'],
        displayName: hit.node.props['displayName'],
        mentionedInTurns: hit.turns.length,
        lastMentionedAt: turnTime(hit.turns.sort().pop()),
      }));
    return { entities };
  }
}

/**
 * #1956 — a turn hit shows the answer as the user read it, without the notes
 * stored for the next turn's model. The render provenance sits in front and
 * would otherwise fill the truncated excerpt.
 */
function storedAnswerText(value: unknown): unknown {
  return typeof value === 'string' ? stripRuntimeNotes(value) : value;
}

/** The key the citation rule rides on, first in the result. */
export const CITATION_RULE_KEY = 'citation';

/**
 * The citation rule for one result, naming one of its own ids as the example:
 * an id copied from elsewhere would be a source this turn never returned.
 */
export function citationRule(exampleRef: string): string {
  return (
    'Every statement in your answer that rests on this result needs the marker ' +
    '`[ref:<id>]` right after it. <id> is the exact value of the `id` (entity) or ' +
    '`turnId` (past turn) field it rests on, copied character for character, e.g. ' +
    `\`[ref:${exampleRef}]\`. Cite only ids a result of this turn returned; a statement ` +
    'no result supports gets no marker. Because this result named a source, your answer ' +
    'needs at least one marker or it fails the fact check and is withheld or rewritten: ' +
    'if none of the results bears on the question, say that the knowledge graph had ' +
    'nothing on it and mark that sentence with the ids you checked. The markers are ' +
    'removed before the user sees the answer.'
  );
}

/**
 * Puts the citation rule in front of a result that names citable sources —
 * exactly the ids the fact check demands a `[ref:…]` marker for
 * (`knowledgeGraphRefsIn` reads the same keys from the text the model got).
 * A result without one stays as it is: no marker can be demanded for it.
 * Behind a Privacy Shield the model gets a digest instead of this object, so
 * neither ids nor the rule reach it, and the fact check demands nothing.
 */
export function withCitationRule(result: Record<string, unknown>): Record<string, unknown> {
  const [example] = knowledgeGraphRefsOfValue(result);
  if (example === undefined) return result;
  return { [CITATION_RULE_KEY]: citationRule(example), ...result };
}

/**
 * A stored turn time as the model reads it: converted from UTC to the active
 * turn's clock zone and named, like a recalled turn (MEM-61). The ordering
 * above runs on the stored UTC values; only the output is converted. A value
 * that is not a string is passed through.
 */
function turnTime(stored: unknown): unknown {
  return typeof stored === 'string' ? formatRecallTime(stored, turnContext.currentTurnTimeZone()) : stored;
}

function sessionInTurnZone(summary: SessionSummary): SessionSummary {
  return { ...summary, firstAt: String(turnTime(summary.firstAt)), lastAt: String(turnTime(summary.lastAt)) };
}

function truncateForOutput(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, max - 1)}…`;
}

/**
 * #1507 — under a Privacy Shield the model's turn search skips turns stored
 * `unprotected`: their answers hold values no shield masked, and the tool
 * result's masking only catches detector-visible spans.
 */
function shieldedSearch(): { excludeUnprotected?: true } {
  // #2551 — the turn's shield as the kernel recorded it; a scope may add one.
  return currentTurnIsShielded() ? { excludeUnprotected: true } : {};
}
