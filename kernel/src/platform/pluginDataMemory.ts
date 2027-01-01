/**
 * #2574 (ADR 0425, D1 + R2) — the memory trees a plugin leaves behind, and
 * their deletion after the SQL part of a data purge committed.
 *
 *   - `/memories/agents/<id>`: the plugin-wide tree, also the legacy prefix
 *     of the default agent's scope (`memoryAccessor.ts`);
 *   - `/memories/private/<slug>/plugins/<id>` for every agent slug;
 *   - top-level trees the plugin claimed (ADR-0256): the claim record
 *     `/memories/_plugin-trees/<tree>.json` names the plugin, or a row of
 *     `LEGACY_MEMORY_TREE_OWNERS_2026_11_26` does. The record goes with the
 *     tree, so another plugin can claim the name afterwards.
 *
 * Memory lives in another store than the tables, so it is deleted after the
 * commit, one tree at a time, and a failure is reported, never thrown.
 */

import type { MemoryStore } from '@idaria/plugin-api';

import { forgetConfirmedTreeOwners } from './boundedGraphServices.js';
import { messageOf } from './pluginDataErrors.js';
import {
  isDeclarableMemoryTree,
  LEGACY_MEMORY_TREE_OWNERS_2026_11_26,
  PLUGIN_TREE_OWNERS_TREE,
} from './memoryTrees.js';

const MEMORIES_ROOT = '/memories';
const AGENT_PRIVATE_ROOT = `${MEMORIES_ROOT}/private`;
const TREE_OWNERS_ROOT = `${MEMORIES_ROOT}/${PLUGIN_TREE_OWNERS_TREE}`;

export type MemoryTreeKind = 'plugin_wide' | 'agent_scope' | 'claimed_tree';

export interface PluginMemoryTree {
  readonly path: string;
  readonly kind: MemoryTreeKind;
  /** The claim record deleted with a claimed tree. */
  readonly claim_record?: string;
}

/** The trees found, and claim records naming the plugin whose tree name a
 *  plugin could never declare (skipped, ADR-0256). */
export interface PluginMemoryScan {
  readonly trees: readonly PluginMemoryTree[];
  readonly invalid_claims: readonly string[];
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

async function claimedTrees(
  store: MemoryStore,
  pluginId: string,
): Promise<{ trees: PluginMemoryTree[]; invalid: string[] }> {
  const trees: PluginMemoryTree[] = [];
  const invalid: string[] = [];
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
      // A record for a name no plugin may declare is not a tree to delete:
      // `/memories/<name>` could be a private or administrator tree.
      if (!isDeclarableMemoryTree(tree)) {
        invalid.push(entry.virtualPath);
        continue;
      }
      trees.push({ path: `${MEMORIES_ROOT}/${tree}`, kind: 'claimed_tree', claim_record: entry.virtualPath });
    }
  }
  for (const [tree, owner] of Object.entries(LEGACY_MEMORY_TREE_OWNERS_2026_11_26)) {
    const treePath = `${MEMORIES_ROOT}/${tree}`;
    if (owner === pluginId && !trees.some((t) => t.path === treePath) && (await store.directoryExists(treePath))) {
      trees.push({ path: treePath, kind: 'claimed_tree' });
    }
  }
  return { trees, invalid };
}

/** The memory trees of `pluginId` that exist, in a stable order. */
export async function readPluginMemoryTrees(store: MemoryStore, pluginId: string): Promise<PluginMemoryScan> {
  const trees: PluginMemoryTree[] = [];
  const pluginWide = `${MEMORIES_ROOT}/agents/${pluginId}`;
  if (await store.directoryExists(pluginWide)) trees.push({ path: pluginWide, kind: 'plugin_wide' });
  for (const slug of (await childDirectories(store, AGENT_PRIVATE_ROOT)).sort()) {
    const scoped = `${AGENT_PRIVATE_ROOT}/${slug}/plugins/${pluginId}`;
    if (await store.directoryExists(scoped)) trees.push({ path: scoped, kind: 'agent_scope' });
  }
  const claimed = await claimedTrees(store, pluginId);
  trees.push(...claimed.trees);
  return { trees, invalid_claims: claimed.invalid };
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
      if (tree.claim_record) {
        if (await store.fileExists(tree.claim_record)) await store.delete(tree.claim_record);
        forgetConfirmedTreeOwners();
      }
      deleted.push(tree.path);
    } catch (err) {
      failed.push(tree.path);
      log(`[plugin-data] could not delete memory tree ${tree.path}: ${messageOf(err)}`);
    }
  }
  return { deleted, failed };
}
