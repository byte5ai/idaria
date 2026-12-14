import { WORKFLOW_TRIGGER_MAX_DEPTH } from '@idaria/conductor-core';
import type { Trigger, ValidationError, ValidationWarning, WorkflowGraph } from '@idaria/conductor-core';

import { EPHEMERAL_SLUG_PREFIX } from './ephemeralRunService.js';

/** The active version of a library workflow, as the publish check reads it. */
export interface PublishedWorkflowGraph {
  slug: string;
  graph: WorkflowGraph;
}

function workflowTriggers(graph: WorkflowGraph): Trigger[] {
  return (graph.triggers ?? []).filter((tr) => tr.kind === 'workflow' && Array.isArray(tr.sourceWorkflows));
}

/**
 * ADR 0435 — the checks of a `workflow` trigger that need more than the graph itself:
 * the workflow's own slug and the ephemeral prefix, `pass` paths against the source
 * workflows' active versions (no agent output crosses), a cycle through the workflow
 * being published (`workflow_trigger_cycle`), and a chain longer than the run-time
 * depth bound (`workflow_trigger_chain_long`, a warning). `published` absent: only the
 * slug rules run (the builder's draft check has no library view).
 */
export function workflowTriggerPublishFindings(
  graph: WorkflowGraph,
  slug: string | undefined,
  published: readonly PublishedWorkflowGraph[] | undefined,
): { errors: ValidationError[]; warnings: ValidationWarning[] } {
  const triggers = workflowTriggers(graph);
  if (triggers.length === 0) return { errors: [], warnings: [] };
  const errors: ValidationError[] = [];
  for (const trigger of triggers) {
    // ADR 0438 §4 — a `pass` path may point at an agent step's result: the follow-up
    // inherits the run's label set. Only the transcript stays refused (conductor-core).
    errors.push(...sourceSlugErrors(trigger, slug));
  }
  if (slug === undefined || published === undefined) return { errors, warnings: [] };

  const edges = triggerEdges([...published.filter((w) => w.slug !== slug), { slug, graph }]);
  const cycle = cycleThrough(slug, edges);
  if (cycle) {
    errors.push({
      code: 'workflow_trigger_cycle',
      message: `workflow triggers would form a cycle: ${cycle.join(' → ')}`,
      nodeIds: triggers.map((tr) => tr.id),
    });
    return { errors, warnings: [] };
  }
  const longest = longestChainThrough(slug, edges);
  const warnings: ValidationWarning[] =
    longest.length - 1 > WORKFLOW_TRIGGER_MAX_DEPTH
      ? [{
          code: 'workflow_trigger_chain_long',
          message:
            `the chain ${longest.join(' → ')} has ${longest.length - 1} follow-ups; only ${WORKFLOW_TRIGGER_MAX_DEPTH} start ` +
            `after a first run, the rest start only on their own`,
          nodeIds: triggers.map((tr) => tr.id),
        }]
      : [];
  return { errors, warnings };
}

function sourceSlugErrors(trigger: Trigger, slug: string | undefined): ValidationError[] {
  const errors: ValidationError[] = [];
  for (const source of trigger.sourceWorkflows ?? []) {
    if (source.toLowerCase().startsWith(EPHEMERAL_SLUG_PREFIX)) {
      errors.push({
        code: 'invalid_workflow_trigger',
        message: `workflow trigger '${trigger.id}' names '${source}': agent-generated (ephemeral) workflows start no other workflow`,
        nodeIds: [trigger.id],
      });
    } else if (slug !== undefined && source === slug) {
      errors.push({
        code: 'invalid_workflow_trigger',
        message: `workflow trigger '${trigger.id}' names the workflow itself ('${source}'); a workflow cannot follow its own runs`,
        nodeIds: [trigger.id],
      });
    }
  }
  return errors;
}

/** source slug → the slugs whose `workflow` trigger follows it (self-loops left out). */
function triggerEdges(workflows: readonly PublishedWorkflowGraph[]): Map<string, Set<string>> {
  const edges = new Map<string, Set<string>>();
  for (const { slug, graph } of workflows) {
    for (const trigger of workflowTriggers(graph)) {
      for (const source of trigger.sourceWorkflows ?? []) {
        if (source === slug) continue;
        (edges.get(source) ?? edges.set(source, new Set()).get(source)!).add(slug);
      }
    }
  }
  return edges;
}

/** A path `slug → … → slug`, or null. */
function cycleThrough(slug: string, edges: ReadonlyMap<string, ReadonlySet<string>>): string[] | null {
  const seen = new Set<string>();
  const walk = (node: string, path: string[]): string[] | null => {
    for (const next of edges.get(node) ?? []) {
      if (next === slug) return [...path, next];
      if (seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return null;
  };
  return walk(slug, [slug]);
}

/** The longest chain of workflows through `slug` (no cycle through it, checked before). */
function longestChainThrough(slug: string, edges: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  const reverse = new Map<string, Set<string>>();
  for (const [source, targets] of edges) {
    for (const target of targets) (reverse.get(target) ?? reverse.set(target, new Set()).get(target)!).add(source);
  }
  const longest = (node: string, next: ReadonlyMap<string, ReadonlySet<string>>, onPath: Set<string>): string[] => {
    let best: string[] = [];
    for (const n of next.get(node) ?? []) {
      // A cycle elsewhere in the library is not this publish's to refuse; do not loop on it.
      if (onPath.has(n)) continue;
      onPath.add(n);
      const tail = [n, ...longest(n, next, onPath)];
      onPath.delete(n);
      if (tail.length > best.length) best = tail;
    }
    return best;
  };
  const before = longest(slug, reverse, new Set([slug])).reverse();
  const after = longest(slug, edges, new Set([slug, ...before]));
  return [...before, slug, ...after];
}
