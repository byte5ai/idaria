import type { MemoryStore } from '@idaria/plugin-api';
import type { KnowledgeGraph } from '@idaria/plugin-api';
import { AGENT_SCOPE_SEP, turnNodeId } from '@idaria/plugin-api';
import { parseSessionTranscript } from './sessionTranscriptParser.js';

export interface BackfillResult {
  scopes: number;
  files: number;
  turns: number;
  /** #2692 — transcript turns the graph already held, left as stored. */
  existingTurns: number;
  skippedFiles: string[];
}

/**
 * On startup, replays every `.md` under `/memories/sessions/<scope>/` into
 * the graph so restarting the middleware doesn't blank the knowledge store.
 * Uses the parser in lockstep with the renderer — any format drift there
 * must be mirrored here, else turns silently get lost.
 *
 * #2692 — a turn the graph already holds is left as stored, never replayed.
 * The transcript lacks what the live turn recorded (`owners`, `userId`,
 * `unprotected`, the identity guard's withholding, and before #2612 the
 * tail-only mark). A replay over the stored turn re-wrote `tailOnly`, the
 * answer text and the capture verdict from that reduced record; a replay
 * under the bare directory scope, next to the agent-qualified live turn
 * (`<agent>::<scope>`, `graphScopeFor`), wrote a second, reduced copy. So a
 * transcript turn counts as stored when any graph scope of the same
 * conversation (bare or agent-qualified) holds a turn at the same time.
 * The backfill restores missing turns; it does not rewrite existing ones.
 * Residual: with `IDARIA_INJECTIVE_SCOPE_KEYS=1` a lossy scope's graph key
 * is not its directory name, so such a turn is not recognised as stored.
 *
 * A restored turn is stored `unprotected` (ADR-0097: unknown provenance
 * counts as unprotected): the transcript holds restored real values (#1534)
 * and does not say whether a shield guarded the turn.
 *
 * Transcripts written before the tail-only mark existed (#2612) carry none:
 * a missing turn of such a transcript replays as remembered, with no way to
 * tell a tail-only one.
 */
export async function backfillGraph(
  store: MemoryStore,
  graph: KnowledgeGraph,
): Promise<BackfillResult> {
  const result: BackfillResult = {
    scopes: 0,
    files: 0,
    turns: 0,
    existingTurns: 0,
    skippedFiles: [],
  };

  if (!(await store.directoryExists('/memories/sessions'))) {
    return result;
  }

  const stored = await storedTurnKeys(graph);
  const top = await store.list('/memories/sessions');
  const scopeDirs = top.filter(
    (e) => e.isDirectory && e.virtualPath !== '/memories/sessions',
  );

  for (const scopeDir of scopeDirs) {
    result.scopes++;
    const scope = scopeDir.virtualPath.slice('/memories/sessions/'.length);
    const entries = await store.list(scopeDir.virtualPath);
    const files = entries
      .filter((e) => !e.isDirectory && e.virtualPath.endsWith('.md'))
      .sort((a, b) => a.virtualPath.localeCompare(b.virtualPath));

    for (const file of files) {
      result.files++;
      const dayMatch = /\/(\d{4}-\d{2}-\d{2})\.md$/.exec(file.virtualPath);
      if (!dayMatch || dayMatch[1] === undefined) {
        result.skippedFiles.push(file.virtualPath);
        continue;
      }
      const day = dayMatch[1];
      const markdown = await store.readFile(file.virtualPath);
      const turns = parseSessionTranscript(day, markdown);
      for (const turn of turns) {
        if (stored.has(turnKey(scope, turn.time))) {
          result.existingTurns++;
          continue;
        }
        // #2612 / ADR-0428 — a turn the transcript marks tail-only (the
        // agent's automatic memory was off when it was written) is replayed
        // tail-only: no embedding, no entity anchors, no cross-session recall.
        await graph.ingestTurn({ scope, ...turn, unprotected: true });
        result.turns++;
      }
    }
  }

  return result;
}

/** The conversation part of a graph scope: `<agent>::<scope>` → `<scope>`. */
function conversationOf(graphScope: string): string {
  const sep = graphScope.indexOf(AGENT_SCOPE_SEP);
  return sep === -1 ? graphScope : graphScope.slice(sep + AGENT_SCOPE_SEP.length);
}

function turnKey(conversation: string, time: string): string {
  return `${conversation}\u0000${time}`;
}

/**
 * Conversation and time of every turn the graph holds, over all scopes
 * (unfiltered read, ids only). The time is taken from the turn id, the same
 * `turnNodeId(scope, time)` the ingest wrote. Accepted cost: the Neon
 * `getSession` marks the turns it reads as accessed (decay), once per
 * opt-in backfill boot.
 */
async function storedTurnKeys(graph: KnowledgeGraph): Promise<Set<string>> {
  const keys = new Set<string>();
  for (const session of await graph.listSessions()) {
    const view = await graph.getSession(session.scope);
    const idPrefix = turnNodeId(session.scope, '');
    for (const { turn } of view?.turns ?? []) {
      if (!turn.id.startsWith(idPrefix)) continue;
      const time = turn.id.slice(idPrefix.length);
      // Both the full graph scope (a directory named like it) and its
      // conversation part (the transcript tree's bare directory) match.
      keys.add(turnKey(session.scope, time));
      keys.add(turnKey(conversationOf(session.scope), time));
    }
  }
  return keys;
}
