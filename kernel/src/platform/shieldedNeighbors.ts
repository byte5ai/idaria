import { isPlanProtectedByFailedTurn } from '@idaria/plugin-api';
import type { GraphNode, GraphNodeType, KnowledgeGraph } from '@idaria/plugin-api';

/**
 * #1540 — a plugin's `ctx.knowledgeGraph.getNeighbors` under a Privacy Shield.
 *
 * The recall legs and a plugin's turn search skip content of turns stored
 * `unprotected` (#1507, #1536). A neighbour walk returned every node as
 * stored: unprotected Turns, Facts extracted from them, MemorableKnowledge
 * derived from them, run traces with tool arguments. Inside a turn that runs
 * under a shield this filter keeps:
 *
 *  - reference nodes that hold no chat text (sessions, entities,
 *    users, channel identities);
 *  - a Turn not stored `unprotected`;
 *  - a Fact or a Plan linked to a known Turn, none of them `unprotected`
 *    (no linked Turn: provenance unknown, dropped), or a Plan whose failed
 *    turn stamped it protected before writing any Turn;
 *  - a MemorableKnowledge not stamped `unprotected` and linked to no
 *    `unprotected` Turn, as the memory recall leg does;
 *  - a PalaiaExcerpt whose memories all pass that check.
 *
 * Every other derived node (run traces, plan steps, topics, conflict and
 * duplicate markers) is dropped: none carries provenance to check.
 */

const REFERENCE_TYPES: ReadonlySet<GraphNodeType> = new Set<GraphNodeType>([
  'Session',
  'OdooEntity',
  'ConfluencePage',
  'PluginEntity',
  'User',
  'ChannelIdentity',
]);

type NeighborGraph = Pick<KnowledgeGraph, 'getNeighbors'>;

function isStampedUnprotected(node: GraphNode): boolean {
  return node.props['unprotected'] === true;
}

/** Linked to at least one Turn, and to no `unprotected` one. */
async function hasProtectedTurn(kg: NeighborGraph, node: GraphNode): Promise<boolean> {
  const turns = (await kg.getNeighbors(node.id)).filter((n) => n.type === 'Turn');
  return turns.length > 0 && !turns.some(isStampedUnprotected);
}

/** A plan's provenance under a shield: its Turns, or with none, what its
 *  failed turn stamped on it. */
async function hasProtectedPlanTurn(kg: NeighborGraph, plan: GraphNode): Promise<boolean> {
  const turns = (await kg.getNeighbors(plan.id)).filter((n) => n.type === 'Turn');
  if (turns.length === 0) return isPlanProtectedByFailedTurn(plan.props);
  return !turns.some(isStampedUnprotected);
}

/**
 * #2333 — a Plan a plugin may read under a Privacy Shield: the current turn's
 * own plan (it runs under this shield; its Turn node lands only after the
 * turn), or one linked to a known Turn, none of them `unprotected`, or with
 * no Turn one its failed turn stamped protected — the plan rule of the recall
 * leg (`listRecentPlans` with `excludeUnprotected`, #1536).
 * The session tail's continuity exception for unprotected turns of the same
 * chat does not extend to plans (ADR-0315).
 */
export async function isPlanReadableUnderShield(
  kg: NeighborGraph,
  plan: GraphNode,
  currentTurnId: string | undefined,
): Promise<boolean> {
  if (isStampedUnprotected(plan)) return false;
  if (currentTurnId !== undefined && plan.props['planId'] === currentTurnId) return true;
  return hasProtectedPlanTurn(kg, plan);
}

/** Not stamped, and linked to no `unprotected` Turn (a missing link is fine). */
async function isProtectedMemory(kg: NeighborGraph, node: GraphNode): Promise<boolean> {
  if (isStampedUnprotected(node)) return false;
  const neighbors = await kg.getNeighbors(node.id);
  return !neighbors.some((n) => n.type === 'Turn' && isStampedUnprotected(n));
}

async function isProtectedExcerpt(kg: NeighborGraph, node: GraphNode): Promise<boolean> {
  const memories = (await kg.getNeighbors(node.id)).filter((n) => n.type === 'MemorableKnowledge');
  if (memories.length === 0) return false;
  for (const memory of memories) {
    if (!(await isProtectedMemory(kg, memory))) return false;
  }
  return true;
}

async function keepUnderShield(kg: NeighborGraph, node: GraphNode): Promise<boolean> {
  if (isStampedUnprotected(node)) return false;
  if (REFERENCE_TYPES.has(node.type) || node.type === 'Turn') return true;
  switch (node.type) {
    case 'Fact':
      return hasProtectedTurn(kg, node);
    case 'Plan':
      return hasProtectedPlanTurn(kg, node);
    case 'MemorableKnowledge':
      return isProtectedMemory(kg, node);
    case 'PalaiaExcerpt':
      return isProtectedExcerpt(kg, node);
    default:
      return false;
  }
}

/** `getNeighbors` for a plugin; filtered when `shieldActive`. */
export async function neighborsForPlugin(
  kg: NeighborGraph,
  nodeId: string,
  shieldActive: boolean,
): Promise<GraphNode[]> {
  const neighbors = await kg.getNeighbors(nodeId);
  if (!shieldActive) return neighbors;
  const keep = await Promise.all(neighbors.map((node) => keepUnderShield(kg, node)));
  return neighbors.filter((_, i) => keep[i]);
}
