/**
 * Spec 2042 §6 criterion 12 — no user- or operator-facing string says
 * "Agent-runtime" (`docs/terminology.md`: retired as a product term; say
 * "agent" or "agent runtime"). The web-ui guards its own messages
 * (`web-ui/app/_lib/noAgentRuntimeTerm.test.ts`); this guards what the
 * middleware shows operators: the bundled manifests (store, install wizard,
 * plugin settings) and the LLM readiness labels (providers page).
 *
 * Identifiers stay: package ids (`@idaria/orchestrator`,
 * `agent-runtime-extras`), config keys (`model`) and environment
 * variables (`AGENT_RUNTIME_MODEL`) are names an operator types, not prose.
 */

import { strict as assert } from 'node:assert';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

import YAML from 'yaml';

import { LLM_PLUGINS } from '../src/platform/pluginLlmReadiness.js';

const MIDDLEWARE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Manifest keys whose string values (and everything below them) are shown
 *  to operators or users. */
const USER_FACING_KEYS = new Set([
  'name',
  'description',
  'label',
  'help',
  'placeholder',
  'title',
  'summary',
  'hint',
  'playbook',
  'guide',
  'when_to_use',
  'not_for',
  'example_prompts',
]);

/** "Agent-runtime" as a word of prose; identifiers around it do not count. */
export function proseMentions(text: string): string[] {
  const hits: string[] = [];
  for (const match of text.matchAll(/agentRuntime/gi)) {
    const at = match.index;
    const before = at > 0 ? text[at - 1]! : ' ';
    const after = text.slice(at + match[0].length);
    // `@idaria/orchestrator`, `harness-agent-runtime`, `@idaria/ui-orchestrator`,
    // `core.agent-runtime`, `AGENT_RUNTIME_MODEL`, `model`.
    if (/[\w@/.\-]/.test(before)) continue;
    if (/^\w/.test(after) && !/^s(?!\w)/.test(after)) continue;
    // The package `agent-runtime-extras` by its id (lowercase only).
    if (match[0] === 'agent-runtime' && after.startsWith('-extras')) continue;
    hits.push(text.slice(Math.max(0, at - 30), at + match[0].length + 30).replace(/\s+/g, ' '));
  }
  return hits;
}

function userFacingStrings(node: unknown, within: boolean, trail: string, out: Array<[string, string]>): void {
  if (typeof node === 'string') {
    if (within) out.push([trail, node]);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, i) => userFacingStrings(item, within, `${trail}[${String(i)}]`, out));
    return;
  }
  if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      userFacingStrings(value, within || USER_FACING_KEYS.has(key), trail ? `${trail}.${key}` : key, out);
    }
  }
}

function bundledManifests(): string[] {
  const dirs = [path.join(MIDDLEWARE, 'packages'), path.join(MIDDLEWARE, 'assets', 'boilerplate')];
  return dirs.flatMap((dir) =>
    readdirSync(dir)
      .map((name) => path.join(dir, name, 'manifest.yaml'))
      .filter((file) => existsSync(file)),
  );
}

describe('spec 2042 criterion 12 — no operator-facing "Agent-runtime" in the middleware', () => {
  it('the word check skips identifiers and catches prose', () => {
    assert.deepEqual(
      proseMentions('Set AGENT_RUNTIME_MODEL, `model`, @idaria/orchestrator, agent-runtime-extras, core.agent-runtime'),
      [],
    );
    assert.equal(proseMentions('Chat AgentRuntime').length, 1);
    assert.equal(proseMentions('the agent runtime’s main loop').length, 1);
    assert.equal(proseMentions('Agentenlaufzeit-Modell').length, 1);
    assert.equal(proseMentions('Agent-runtime-Extras: ContextRetriever').length, 1);
    assert.equal(proseMentions('alle Agent runtimes nutzen es').length, 1);
  });

  it('criterion 12: no bundled manifest says "Agent-runtime" in a name, label, description, guide or playbook', () => {
    const manifests = bundledManifests();
    assert.ok(manifests.length > 10, `found ${String(manifests.length)} bundled manifests`);
    const hits: string[] = [];
    for (const file of manifests) {
      const strings: Array<[string, string]> = [];
      userFacingStrings(YAML.parse(readFileSync(file, 'utf8')), false, '', strings);
      for (const [where, text] of strings) {
        for (const hit of proseMentions(text)) hits.push(`${path.relative(MIDDLEWARE, file)} ${where}: …${hit}…`);
      }
    }
    assert.deepEqual(hits, []);
  });

  it('criterion 12: no LLM readiness label (providers page) says "Agent-runtime"', () => {
    const hits = LLM_PLUGINS.filter((p) => proseMentions(p.label).length > 0).map((p) => `${p.id}: ${p.label}`);
    assert.deepEqual(hits, []);
  });
});
