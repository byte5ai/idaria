import type { MemoryStore } from '@idaria/plugin-api';
import type { KnowledgeGraph } from '@idaria/plugin-api';
import { turnNodeId } from '@idaria/plugin-api';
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
 * The transcript lacks fields the live turn has (`owners`, `userId`,
 * `unprotected`, the identity guard's withholding, and before #2612 the
 * tail-only mark), so a replay could only write a reduced record over it.
 * The backfill restores missing turns; it does not rewrite existing ones.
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

  const top = await store.list('/memories/sessions');
  const scopeDirs = top.filter(
    (e) => e.isDirectory && e.virtualPath !== '/memories/sessions',
  );

  for (const scopeDir of scopeDirs) {
    result.scopes++;
    const scope = scopeDir.virtualPath.slice('/memories/sessions/'.length);
    const stored = await storedTurnIds(graph, scope);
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
        if (stored.has(turnNodeId(scope, turn.time))) {
          result.existingTurns++;
          continue;
        }
        // #2612 / ADR-0428 — a turn the transcript marks tail-only (the
        // agent's automatic memory was off when it was written) is replayed
        // tail-only: no embedding, no entity anchors, no cross-session recall.
        await graph.ingestTurn({ scope, ...turn });
        result.turns++;
      }
    }
  }

  return result;
}

/** The ids of every turn the graph holds for `scope` (unfiltered read). */
async function storedTurnIds(graph: KnowledgeGraph, scope: string): Promise<Set<string>> {
  const view = await graph.getSession(scope);
  return new Set(view?.turns.map((t) => t.turn.id) ?? []);
}
