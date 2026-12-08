/**
 * #2574 (ADR 0425, D1 + R2) — the memory trees a plugin leaves behind, and
 * their deletion after the SQL part of a data purge committed.
 *
 *   - `/memories/agents/<id>`: the plugin-wide tree, also the legacy prefix
 *     of the default agent's scope (`memoryAccessor.ts`);
 *   - `/memories/orchestrators/<slug>/plugins/<id>` for every agent slug;
 *   - top-level trees the plugin claimed (ADR-0256): the claim record
 *     `/memories/_plugin-trees/<tree>.json` names the plugin, or a row of
 *     `LEGACY_MEMORY_TREE_OWNERS_2026_11_26` does. The record goes with the
 *     tree, so another plugin can claim the name afterwards.
 *
 * Memory lives in another store than the tables, so it is deleted after the
 * commit, one tree at a time, and a failure is reported, never thrown.
 */

import type { MemoryStore } from '@idaria/plugin-api';

import { LEGACY_MEMORY_TREE_OWNERS_2026_11_26, PLUGIN_TREE_OWNERS_TREE } from './memoryTrees.js';

const MEMORIES_ROOT = '/memories';
const ORCHESTRATORS_ROOT = `${MEMORIES_ROOT}/orchestrators`;
const TREE_OWNERS_ROOT = `${MEMORIES_ROOT}/${PLUGIN_TREE_OWNERS_TREE}`;

export type MemoryTreeKind = 'plugin_wide' | 'agent_scope' | 'claimed_tree';

export interface PluginMemoryTree {
  readonly path: string;
  readonly kind: MemoryTreeKind;
  /** The claim record deleted with a claimed tree. */
  readonly claim_record?: string;
}

export interface MemoryDeleteOutcome {
  readonly deleted: readonly string[];
  readonly failed: readonly string[];
}

/** Direct child directories of `dir` (the store lists two levels deep). */
async function childDirectories(store: MemoryStore, dir: string): Promise<string[]> {
  if (!(await store.directoryExists(dir))) return [];
  const entries = await store.list(dir);
  return entries
    .filter((e) => e.isDirectory && e.virtualPath.startsWith(`${dir}/`))
    .map((e) => e.virtualPath.slice(dir.length + 1))
    .filter((rest) => rest.length > 0 && !rest.includes('/'));
}

async function claimedTrees(store: MemoryStore, pluginId: string): Promise<PluginMemoryTree[]> {
  const trees: PluginMemoryTree[] = [];
  if (await store.directoryExists(TREE_OWNERS_ROOT)) {
    const entries = await store.list(TREE_OWNERS_ROOT);
    for (const entry of entries) {
      const rest = entry.virtualPath.slice(TREE_OWNERS_ROOT.length + 1);
      if (entry.isDirectory || rest.includes('/') || !rest.endsWith('.json')) continue;
      let owner: unknown;
      try {
        owner = (JSON.parse(await store.readFile(entry.virtualPath)) as { pluginId?: unknown }).pluginId;
      } catch {
        continue; // an unreadable record owns the tree for nobody (ADR-0256)
      }
      if (owner !== pluginId) continue;
      const tree = rest.slice(0, -'.json'.length);
      trees.push({ path: `${MEMORIES_ROOT}/${tree}`, kind: 'claimed_tree', claim_record: entry.virtualPath });
    }
  }
  for (const [tree, owner] of Object.entries(LEGACY_MEMORY_TREE_OWNERS_2026_11_26)) {
    const treePath = `${MEMORIES_ROOT}/${tree}`;
    if (owner === pluginId && !trees.some((t) => t.path === treePath) && (await store.directoryExists(treePath))) {
      trees.push({ path: treePath, kind: 'claimed_tree' });
    }
  }
  return trees;
}

/** The memory trees of `pluginId` that exist, in a stable order. */
export async function readPluginMemoryTrees(store: MemoryStore, pluginId: string): Promise<PluginMemoryTree[]> {
  const trees: PluginMemoryTree[] = [];
  const pluginWide = `${MEMORIES_ROOT}/agents/${pluginId}`;
  if (await store.directoryExists(pluginWide)) trees.push({ path: pluginWide, kind: 'plugin_wide' });
  for (const slug of (await childDirectories(store, ORCHESTRATORS_ROOT)).sort()) {
    const scoped = `${ORCHESTRATORS_ROOT}/${slug}/plugins/${pluginId}`;
    if (await store.directoryExists(scoped)) trees.push({ path: scoped, kind: 'agent_scope' });
  }
  trees.push(...(await claimedTrees(store, pluginId)));
  return trees;
}

/** Delete each tree (recursive), then its claim record. Never throws. */
export async function deletePluginMemoryTrees(
  store: MemoryStore,
  trees: readonly PluginMemoryTree[],
  log: (msg: string) => void,
): Promise<MemoryDeleteOutcome> {
  const deleted: string[] = [];
  const failed: string[] = [];
  for (const tree of trees) {
    try {
      if (await store.directoryExists(tree.path)) await store.delete(tree.path);
      if (tree.claim_record && (await store.fileExists(tree.claim_record))) await store.delete(tree.claim_record);
      deleted.push(tree.path);
    } catch (err) {
      failed.push(tree.path);
      log(`[plugin-data] could not delete memory tree ${tree.path}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return { deleted, failed };
}
